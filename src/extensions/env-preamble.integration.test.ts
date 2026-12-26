import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CachedServices,
  getChildServices,
  terminateChildSession,
} from "@gigamori/pi-child-session-core";
import { InMemoryCredentialStore, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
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

const USER_MARKER = "USER-ENV-MARKER-7c2e41";
const DEFAULT_BODY_MARKER = "Read these facts instead of falling back on training-data defaults";
const DEFAULT_BODY_HEADING = "## platform";
const TIME_MARKER = "[env] current time:";
const TAGGED = `# Notes\n\n<pi-studio-env id="env">\n${USER_MARKER}\n</pi-studio-env>\n`;
const EMPTY_TAGGED = '# Notes\n\n<pi-studio-env id="env"></pi-studio-env>\n';
const IDLESS_TAGGED = `# Notes\n\n<pi-studio-env>\n${USER_MARKER}\n</pi-studio-env>\n`;
const IDLESS_EMPTY_TAGGED = "# Notes\n\n<pi-studio-env></pi-studio-env>\n";

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;
let requests: Request[];
const cleanups: Array<() => Promise<void>> = [];

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "env-preamble-it-")));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({ provider: "faux" });
  requests = [];
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true });
});

const writeAgentsMd = (dir: string, body: string) => writeFileSync(join(dir, "AGENTS.md"), body);

function hermeticPreamble(): ExtensionFactory {
  return createEnvPreambleExtension({
    deps: {
      run: async () => ({ kind: "exit", code: 1, stdout: "" }),
      stat: async () => ({ dev: 1n, ino: 5n }),
    },
    cache: new FactsCache(),
    platform: "linux",
    agentDir,
  });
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

const systemText = (request: Request) =>
  request
    .filter((line) => line.role === "system")
    .map((line) => line.text)
    .join("\n");

const nonSystemText = (request: Request) =>
  request
    .filter((line) => line.role !== "system")
    .map((line) => line.text)
    .join("\n");

async function runPrompt(session: { prompt(text: string): Promise<void> }): Promise<Request> {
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

async function parentSession(factories: ExtensionFactory[]) {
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

async function childSession(ids: string[], factories: any[]) {
  const services: CachedServices = await getChildServices(new Map(), {
    cwd,
    systemPrompt: "",
    extensionIds: ids,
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

describe("G4: a parent session built through the SDK, context files read from a temporary agentDir", () => {
  it("carries the user's block once and no default body when AGENTS.md has the tag", async () => {
    writeAgentsMd(agentDir, TAGGED);
    const session = await parentSession([hermeticPreamble()]);

    const request = await runPrompt(session);

    const system = systemText(request);
    expect(occurrences(system, USER_MARKER)).toBe(1);
    expect(occurrences(nonSystemText(request), USER_MARKER)).toBe(0);
    expect(system).not.toContain(DEFAULT_BODY_MARKER);
    expect(system).not.toContain(DEFAULT_BODY_HEADING);
    expect(occurrences(nonSystemText(request), TIME_MARKER)).toBe(1);
  });

  it("carries the default body once, with the same session wiring, when AGENTS.md is absent", async () => {
    const session = await parentSession([hermeticPreamble()]);

    const request = await runPrompt(session);

    const system = systemText(request);
    expect(system).not.toContain(USER_MARKER);
    expect(occurrences(system, DEFAULT_BODY_MARKER)).toBe(1);
    expect(occurrences(system, DEFAULT_BODY_HEADING)).toBe(1);
    expect(occurrences(nonSystemText(request), TIME_MARKER)).toBe(1);
  });

  it("carries neither body nor time value when the tag in AGENTS.md is empty", async () => {
    writeAgentsMd(agentDir, EMPTY_TAGGED);
    const session = await parentSession([hermeticPreamble()]);

    const request = await runPrompt(session);

    const system = systemText(request);
    expect(system).not.toContain(DEFAULT_BODY_MARKER);
    expect(system).not.toContain(DEFAULT_BODY_HEADING);
    expect(occurrences(system, '<pi-studio-env id="env"></pi-studio-env>')).toBe(1);
    expect(occurrences(nonSystemText(request), TIME_MARKER)).toBe(0);
  });

  it("keeps the id-less form working: its block is the user's block and no default body arrives", async () => {
    writeAgentsMd(agentDir, IDLESS_TAGGED);
    const session = await parentSession([hermeticPreamble()]);

    const request = await runPrompt(session);

    const system = systemText(request);
    expect(occurrences(system, USER_MARKER)).toBe(1);
    expect(system).not.toContain(DEFAULT_BODY_MARKER);
    expect(system).not.toContain(DEFAULT_BODY_HEADING);
  });

  it("keeps the id-less empty tag working as the stop marker", async () => {
    writeAgentsMd(agentDir, IDLESS_EMPTY_TAGGED);
    const session = await parentSession([hermeticPreamble()]);

    const request = await runPrompt(session);

    const system = systemText(request);
    expect(system).not.toContain(DEFAULT_BODY_MARKER);
    expect(system).not.toContain(DEFAULT_BODY_HEADING);
    expect(occurrences(nonSystemText(request), TIME_MARKER)).toBe(0);
  });

  it("treats a tag in the project's AGENTS.md like one in the global file", async () => {
    writeAgentsMd(cwd, TAGGED);
    const session = await parentSession([hermeticPreamble()]);

    const request = await runPrompt(session);

    expect(occurrences(systemText(request), USER_MARKER)).toBe(1);
    expect(systemText(request)).not.toContain(DEFAULT_BODY_MARKER);
  });
});

describe("G5: a child session built through child-session-core's services", () => {
  it("receives the user's block once and no default body when AGENTS.md has the tag", async () => {
    writeAgentsMd(agentDir, TAGGED);
    const session = await childSession(["local:env-preamble"], [hermeticPreamble()]);

    const request = await runPrompt(session);

    const system = systemText(request);
    expect(occurrences(system, USER_MARKER)).toBe(1);
    expect(system).not.toContain(DEFAULT_BODY_MARKER);
    expect(system).not.toContain(DEFAULT_BODY_HEADING);
    expect(occurrences(nonSystemText(request), TIME_MARKER)).toBe(1);
  });

  it("receives the default body once when AGENTS.md is absent", async () => {
    const session = await childSession(["local:env-preamble"], [hermeticPreamble()]);

    const request = await runPrompt(session);

    const system = systemText(request);
    expect(system).not.toContain(USER_MARKER);
    expect(occurrences(system, DEFAULT_BODY_MARKER)).toBe(1);
    expect(occurrences(system, DEFAULT_BODY_HEADING)).toBe(1);
  });

  it("gets the same two outcomes from the real child registration table row", async () => {
    const entry = getChildExtensionEntries({ sessionCwd: cwd }).find(
      (e) => e.id === "local:env-preamble",
    );
    expect(entry?.factory).toBeDefined();

    const without = await childSession([entry!.id], [entry!.factory]);
    const defaulted = await runPrompt(without);
    expect(occurrences(systemText(defaulted), DEFAULT_BODY_MARKER)).toBe(1);

    requests = [];
    writeAgentsMd(agentDir, TAGGED);
    const withTag = await childSession([entry!.id], [entry!.factory]);
    const tagged = await runPrompt(withTag);
    expect(occurrences(systemText(tagged), USER_MARKER)).toBe(1);
    expect(systemText(tagged)).not.toContain(DEFAULT_BODY_MARKER);
  });
});
