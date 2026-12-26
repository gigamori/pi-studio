import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  getCurrentSystemPrompt,
} from "@earendil-works/pi-ai";
import {
  type ExtensionFactory,
  ModelRuntime,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
} from "@earendil-works/pi-coding-agent";
import { stripAvailableToolsExtension } from "./strip-available-tools.ts";

const WARNING = "[strip-available-tools]";

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;
let prompts: string[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "strip-tools-it-"));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({ provider: "faux" });
  prompts = [];
});

afterEach(() => {
  vi.restoreAllMocks();
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true });
});

async function session(extensionFactories: ExtensionFactory[]) {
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

async function promptSeenByProvider(extensionFactories: ExtensionFactory[]): Promise<string> {
  const s = await session(extensionFactories);
  faux.setResponses([
    (context) => {
      prompts.push(getCurrentSystemPrompt(context.messages));
      return fauxAssistantMessage("done");
    },
  ]);
  await s.prompt("go");
  expect(prompts).toHaveLength(1);
  return prompts[0]!;
}

function strippedWarnings(warn: { mock: { calls: unknown[][] } }): unknown[][] {
  return warn.mock.calls.filter((args) => String(args[0]).startsWith(WARNING));
}

describe("the system prompt a provider receives from a real session", () => {
  it("has a <tools> section ending with the wording the extension matches when the extension is off", async () => {
    const prompt = await promptSeenByProvider([]);
    expect(prompt).toMatch(/<tools>\n[\s\S]*?Additional tools may be available\.\n<\/tools>\n\n/);
  });

  it("has no <tools> section and keeps the other sections when the extension is on", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const baseline = await promptSeenByProvider([]);
    prompts = [];
    const prompt = await promptSeenByProvider([stripAvailableToolsExtension]);
    expect(prompt).not.toContain("<tools>");
    expect(prompt).not.toContain("Additional tools may be available.");
    expect(prompt).toContain("<rules>");
    expect(prompt).toContain("<cwd>");
    expect(prompt).toBe(baseline.replace(/<tools>\n[\s\S]*?\n<\/tools>\n\n/, ""));
    expect(strippedWarnings(warn)).toEqual([]);
  });
});
