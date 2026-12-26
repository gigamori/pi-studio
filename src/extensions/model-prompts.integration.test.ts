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
const { createModelPromptsExtension } = await import("@gigamori/pi-model-prompts");
const { createSystemPromptExtension } = await import("./system-prompt-editor.ts");
const { getChildExtensionEntries } = await import("./index.ts");

const ALPHA_MARKER = "ALPHA-ONLY-MARKER-3f9a";
const BETA_MARKER = "BETA-ONLY-MARKER-81c2";
const PROVIDER_MARKER = "FAUX-PROVIDER-MARKER-5d07";
const PROJECT_MARKER = "PROJECT-FILE-MARKER-c4e1";
const CUSTOM_BASE = "CUSTOM-BASE-PROMPT-0b6d";

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;
let systems: string[];
const cleanups: Array<() => Promise<void>> = [];

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "model-prompts-it-")));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(agentDir, "model-prompts"), { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({ provider: "faux", models: [{ id: "alpha-1" }, { id: "beta-1" }] });
  systems = [];
  writeGlobal("10-alpha.md", "model: alpha-*", ALPHA_MARKER);
  writeGlobal("20-beta.md", "model: beta-*", BETA_MARKER);
  writeGlobal("30-faux.md", "provider: faux", PROVIDER_MARKER);
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true });
});

function writeGlobal(name: string, front: string, body: string) {
  writeFileSync(join(agentDir, "model-prompts", name), `---\n${front}\n---\n${body}\n`);
}

function writeProject(name: string, front: string, body: string) {
  mkdirSync(join(cwd, ".pi", "model-prompts"), { recursive: true });
  writeFileSync(join(cwd, ".pi", "model-prompts", name), `---\n${front}\n---\n${body}\n`);
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c: any) => (c?.type === "text" ? c.text : "")).join("");
}

function systemOf(messages: any[]): string {
  return messages
    .filter((m) => m.role === "system")
    .map((m) =>
      [
        textOf(m.content),
        ...Object.values(m.sections ?? {}).filter((v): v is string => typeof v === "string"),
      ].join("\n"),
    )
    .join("\n");
}

async function runPrompt(session: { prompt(text: string): Promise<void> }): Promise<string> {
  const before = systems.length;
  faux.setResponses([
    (context: { messages: unknown[] }) => {
      systems.push(systemOf(context.messages as any[]));
      return fauxAssistantMessage("done");
    },
  ]);
  await session.prompt("go");
  expect(systems).toHaveLength(before + 1);
  return systems[before]!;
}

async function parentSession(factories: ExtensionFactory[], modelId: string) {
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
    model: faux.getModel(modelId),
  });
  return created.session;
}

async function childSession(ids: string[], factories: any[], modelId: string, trusted: boolean) {
  const services: CachedServices = await getChildServices(new Map(), {
    cwd,
    systemPrompt: "",
    extensionIds: ids,
    extensionFactories: factories,
    projectTrusted: trusted,
  });
  services.modelRuntime.registerNativeProvider(faux.provider);
  const { session } = await createAgentSessionFromServices({
    services,
    sessionManager: SessionManager.inMemory(cwd),
    model: faux.getModel(modelId),
  });
  cleanups.push(() => terminateChildSession(session));
  return session;
}

const count = (text: string, needle: string) => text.split(needle).length - 1;

describe("a parent session built through the SDK", () => {
  it("sends the files of the selected model, and those of the new model on the run after a switch", async () => {
    const session = await parentSession([createModelPromptsExtension({ agentDir })], "alpha-1");

    const first = await runPrompt(session);
    expect(count(first, ALPHA_MARKER)).toBe(1);
    expect(count(first, PROVIDER_MARKER)).toBe(1);
    expect(first).not.toContain(BETA_MARKER);
    expect(first.indexOf(ALPHA_MARKER)).toBeLessThan(first.indexOf(PROVIDER_MARKER));

    await session.setModel(faux.getModel("beta-1")!);
    const second = await runPrompt(session);
    expect(count(second, BETA_MARKER)).toBe(1);
    expect(count(second, PROVIDER_MARKER)).toBe(1);
    expect(second).not.toContain(ALPHA_MARKER);

    await session.setModel(faux.getModel("alpha-1")!);
    const third = await runPrompt(session);
    expect(count(third, ALPHA_MARKER)).toBe(1);
    expect(third).not.toContain(BETA_MARKER);
  });

  it("keeps the files on top of a custom prompt from the system-prompt editor placed first", async () => {
    const session = await parentSession(
      [createSystemPromptExtension(() => CUSTOM_BASE), createModelPromptsExtension({ agentDir })],
      "alpha-1",
    );

    const system = await runPrompt(session);
    expect(count(system, CUSTOM_BASE)).toBe(1);
    expect(count(system, ALPHA_MARKER)).toBe(1);
    expect(system.indexOf(CUSTOM_BASE)).toBeLessThan(system.indexOf(ALPHA_MARKER));
  });

  it("sends the model section of the model in use for a stored prompt, also after a switch", async () => {
    let stored: string | null = null;
    const session = await parentSession([createSystemPromptExtension(() => stored)], "alpha-1");
    const sectionOf = (text: string) => text.match(/^<model>\n[^\n]*\n<\/model>$/m)?.[0];

    const base = await runPrompt(session);
    const alphaSection = sectionOf(base);
    expect(alphaSection).toContain("alpha-1");
    stored = `${CUSTOM_BASE}\n${alphaSection}`;

    const first = await runPrompt(session);
    expect(count(first, CUSTOM_BASE)).toBe(1);
    expect(sectionOf(first)).toBe(alphaSection);

    await session.setModel(faux.getModel("beta-1")!);
    const second = await runPrompt(session);
    expect(count(second, CUSTOM_BASE)).toBe(1);
    expect(sectionOf(second)).toContain("beta-1");
    expect(second).not.toContain("alpha-1");
    expect(count(second, "<model>")).toBe(1);
  });
});

describe("a child session built through child-session-core's services, from the real table row", () => {
  const row = () => {
    const entry = getChildExtensionEntries({ sessionCwd: cwd }).find(
      (e) => e.id === "local:model-prompts",
    );
    expect(entry?.factory).toBeDefined();
    expect(entry?.mandatory).toBe(true);
    return entry!;
  };

  it("gets the files of its own model, not those of another", async () => {
    const entry = row();

    const alpha = await runPrompt(await childSession([entry.id], [entry.factory], "alpha-1", true));
    expect(count(alpha, ALPHA_MARKER)).toBe(1);
    expect(alpha).not.toContain(BETA_MARKER);

    const beta = await runPrompt(await childSession([entry.id], [entry.factory], "beta-1", true));
    expect(count(beta, BETA_MARKER)).toBe(1);
    expect(count(beta, PROVIDER_MARKER)).toBe(1);
    expect(beta).not.toContain(ALPHA_MARKER);
  });

  it("reads the project directory only when the project is trusted", async () => {
    writeProject("40-project.md", "provider: faux", PROJECT_MARKER);
    const entry = row();

    const trusted = await runPrompt(
      await childSession([entry.id], [entry.factory], "alpha-1", true),
    );
    expect(count(trusted, PROJECT_MARKER)).toBe(1);
    expect(count(trusted, ALPHA_MARKER)).toBe(1);

    const untrusted = await runPrompt(
      await childSession([entry.id], [entry.factory], "alpha-1", false),
    );
    expect(untrusted).not.toContain(PROJECT_MARKER);
    expect(count(untrusted, ALPHA_MARKER)).toBe(1);
  });
});
