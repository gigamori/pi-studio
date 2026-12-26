import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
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
    createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
  },
  commands: { registerCommand: () => ({ dispose() {} }) },
  Uri: { file: (p: string) => ({ fsPath: p }) },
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
const { FactsCache, detectEnvBlocks } = await import("../env-facts/index.ts");
const { SKILL_NAME } = await import("../env-skill/skill-md.ts");

const USER_MARKER = "USER-ENV-MARKER-3b9d17";
const DEFAULT_BODY_MARKER = "Read these facts instead of falling back on training-data defaults";

let root: string;
let cwd: string;
let agentDir: string;
let storage: string;
let script: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "env-skill-it-")));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  storage = join(root, "storage");
  script = join(root, "ext", "dist", "skills", "pi-studio-env", "pi-studio-env.mjs");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(join(root, "ext", "dist", "skills", "pi-studio-env"), { recursive: true });
  writeFileSync(script, "export {};\n", "utf-8");
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({ provider: "faux" });
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true });
});

function preamble(
  skill:
    | { scriptPath: string; rootDir: string; runtime?: { execPath: string; electron: boolean } }
    | undefined,
) {
  return createEnvPreambleExtension({
    deps: {
      run: async () => ({ kind: "exit", code: 1, stdout: "" }),
      stat: async () => ({ dev: 1n, ino: 5n }),
    },
    cache: new FactsCache(),
    platform: "linux",
    agentDir,
    skill,
  });
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c: any) => (c?.type === "text" ? c.text : "")).join("");
}

async function systemPromptOf(skill: Parameters<typeof preamble>[0]) {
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
      extensionFactories: [preamble(skill)],
    },
  });
  const { session } = await createAgentSessionFromServices({
    services,
    sessionManager: SessionManager.inMemory(cwd),
    model: faux.getModel(),
  });
  await session.bindExtensions({});
  const seen: string[] = [];
  faux.setResponses([
    (context: { messages: any[] }) => {
      for (const m of context.messages) {
        if (m.role !== "system") continue;
        const sections = m.sections
          ? Object.values(m.sections).filter((v): v is string => typeof v === "string")
          : [];
        seen.push([textOf(m.content), ...sections].join("\n"));
      }
      return fauxAssistantMessage("done");
    },
  ]);
  await session.prompt("go");
  expect(seen.length).toBeGreaterThan(0);
  return seen.join("\n");
}

function skillMdOf(system: string): string {
  const location = system.match(/<location>([^<]*pi-studio-env[^<]*SKILL\.md)<\/location>/);
  expect(location?.[1]).toBeDefined();
  return readFileSync(location![1]!, "utf-8");
}

const forward = (p: string) => p.replace(/\\/g, "/");

describe("the pi-studio-env skill in a real session", () => {
  it("is listed in the system prompt without being read as the user's block, and the default body still arrives", async () => {
    const system = await systemPromptOf({ scriptPath: script, rootDir: storage });

    expect(system).toContain("<available_skills>");
    expect(system).toContain(`<name>${SKILL_NAME}</name>`);
    const location = system.match(/<location>([^<]*pi-studio-env[^<]*SKILL\.md)<\/location>/);
    expect(location?.[1]).toBeDefined();
    expect(readFileSync(location![1]!, "utf-8")).toContain(script.replace(/\\/g, "/"));
    expect(detectEnvBlocks(system).present).toBe(false);
    expect(system.split(DEFAULT_BODY_MARKER).length - 1).toBe(1);
  });

  it("starts the script with the runtime the extension was given, in the SKILL.md a session reads", async () => {
    const system = await systemPromptOf({
      scriptPath: script,
      rootDir: storage,
      runtime: { execPath: "/opt/Editor/editor", electron: true },
    });

    expect(skillMdOf(system)).toContain(
      `ELECTRON_RUN_AS_NODE=1 "/opt/Editor/editor" "${forward(script)}" --agent-dir`,
    );
  });

  it("starts the script with this process's own executable when no runtime is given", async () => {
    const system = await systemPromptOf({ scriptPath: script, rootDir: storage });

    const md = skillMdOf(system);
    const variable = process.versions.electron ? "ELECTRON_RUN_AS_NODE=1 " : "";
    expect(md).toContain(
      `${variable}"${forward(process.execPath)}" "${forward(script)}" --agent-dir`,
    );
    expect(md).not.toMatch(/^node /m);
  });

  it("leaves the user's block as the only block, and the default body out, when AGENTS.md has one", async () => {
    writeFileSync(
      join(agentDir, "AGENTS.md"),
      `<pi-studio-env id="env">\n${USER_MARKER}\n</pi-studio-env>\n`,
      "utf-8",
    );

    const system = await systemPromptOf({ scriptPath: script, rootDir: storage });

    expect(system).toContain(`<name>${SKILL_NAME}</name>`);
    const detection = detectEnvBlocks(system);
    expect(detection.blocks).toHaveLength(1);
    expect(detection.blocks[0]?.body).toContain(USER_MARKER);
    expect(system).not.toContain(DEFAULT_BODY_MARKER);
  });

  it("offers no skill when the extension has no skill paths", async () => {
    const system = await systemPromptOf(undefined);

    expect(system).not.toContain(`<name>${SKILL_NAME}</name>`);
    expect(system.split(DEFAULT_BODY_MARKER).length - 1).toBe(1);
  });

  it("offers no skill, and still injects the default body, when the bundled script is missing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    rmSync(script);

    const system = await systemPromptOf({ scriptPath: script, rootDir: storage });

    expect(system).not.toContain(`<name>${SKILL_NAME}</name>`);
    expect(system.split(DEFAULT_BODY_MARKER).length - 1).toBe(1);
    expect(warn.mock.calls.flat().join("\n")).toContain("skill not offered");
    warn.mockRestore();
  });
});
