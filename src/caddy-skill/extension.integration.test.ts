import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import type { CaddySetup, RootCertificateResult } from "../browser-chat.ts";
import { ROOT_CERTIFICATE_USE_NOTE } from "../browser-caddy-files.ts";
import { createCaddySkillExtension } from "./extension.ts";
import { CADDY_ROOT_CERTIFICATE_TOOL, CADDY_SKILL_NAME } from "./skill-md.ts";

let root: string;
let cwd: string;
let agentDir: string;
let storage: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "caddy-skill-it-")));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  storage = join(root, "storage");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({ provider: "faux" });
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true });
});

function setupIn(dir: string): CaddySetup {
  return {
    dir,
    generatedFile: join(dir, "Caddyfile.generated"),
    authFile: join(dir, "restricted-auth.caddy"),
    power: { origins: ["https://10.8.0.4"], portBase: 8101, portCount: 20 },
    restricted: { origins: ["https://localhost:8444"], portBase: 8201, portCount: 20 },
  };
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c: any) => (c?.type === "text" ? c.text : "")).join("");
}

const never = async (): Promise<RootCertificateResult> => {
  throw new Error("the root certificate was not to be shown");
};

async function sessionWith(
  setup: () => CaddySetup | undefined,
  revealRootCertificate: () => Promise<RootCertificateResult> = never,
): Promise<AgentSession> {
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
      extensionFactories: [
        createCaddySkillExtension({
          setup,
          revealRootCertificate,
          rootDir: storage,
          platform: "win32",
        }),
      ],
    },
  });
  const { session } = await createAgentSessionFromServices({
    services,
    sessionManager: SessionManager.inMemory(cwd),
    model: faux.getModel(),
  });
  await session.bindExtensions({});
  return session;
}

async function systemPromptOf(session: AgentSession): Promise<string> {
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

const forward = (p: string) => p.replace(/\\/g, "/");

describe("the pi-studio-caddy skill in a real session", () => {
  it("is listed while there is a setup, and its SKILL.md names the generated Caddyfile", async () => {
    const caddyDir = join(agentDir, "caddy");
    const system = await systemPromptOf(await sessionWith(() => setupIn(caddyDir)));

    expect(system).toContain(`<name>${CADDY_SKILL_NAME}</name>`);
    const location = system.match(/<location>([^<]*pi-studio-caddy[^<]*SKILL\.md)<\/location>/);
    expect(location?.[1]).toBeDefined();
    const md = readFileSync(location![1]!, "utf-8");
    expect(md).toContain(`\`${forward(join(caddyDir, "Caddyfile.generated"))}\``);
    expect(md).toContain(`\`${forward(join(caddyDir, "caddy.exe"))}\``);
    expect(md).toContain(`\`${forward(join(caddyDir, "restricted-auth.caddy"))}\``);
    expect(md).toContain(
      "origins `https://10.8.0.4` (`pi.browserAccess.power.origins`); ports 8101 to 8120",
    );
    expect(md).toContain(
      "origins `https://localhost:8444` (`pi.browserAccess.restricted.origins`); ports 8201 to 8220",
    );
    expect(md).toContain("\tadmin off");
    expect(md).not.toContain("allowedPaths");
    expect(md).not.toContain("127.0.0.1:2019");
  });

  it("leaves out an entry the setup does not have, and names no allowedPaths for a directory outside the agent dir", async () => {
    const outside = join(root, "elsewhere", "caddy");
    const system = await systemPromptOf(
      await sessionWith(() => ({ ...setupIn(outside), restricted: undefined })),
    );
    const location = system.match(/<location>([^<]*pi-studio-caddy[^<]*SKILL\.md)<\/location>/);
    const md = readFileSync(location![1]!, "utf-8");

    expect(md).toContain(`\`${forward(join(outside, "Caddyfile.generated"))}\``);
    expect(md).toContain("Power access (the admin's entry)");
    expect(md).not.toContain("Restricted access (the members' entry)");
    expect(md).not.toContain("restricted-auth.caddy");
    expect(md).not.toContain("allowedPaths");
  });

  it("is not listed while there is no setup", async () => {
    const system = await systemPromptOf(await sessionWith(() => undefined));

    expect(system).not.toContain(`<name>${CADDY_SKILL_NAME}</name>`);
  });

  it("is listed after /reload once a setup appears", async () => {
    let setup: CaddySetup | undefined;
    const session = await sessionWith(() => setup);
    expect(await systemPromptOf(session)).not.toContain(`<name>${CADDY_SKILL_NAME}</name>`);

    setup = setupIn(join(agentDir, "caddy"));
    await session.reload();

    expect(await systemPromptOf(session)).toContain(`<name>${CADDY_SKILL_NAME}</name>`);
  });
});

async function callTool(session: AgentSession): Promise<{ text: string; isError: boolean }> {
  let answered: { text: string; isError: boolean } | undefined;
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall(CADDY_ROOT_CERTIFICATE_TOOL, {}, { id: "call-1" })], {
      stopReason: "toolUse",
    }),
    (context: { messages: any[] }) => {
      const result = context.messages.find((m) => m.role === "toolResult");
      answered = { text: textOf(result?.content), isError: result?.isError === true };
      return fauxAssistantMessage("done");
    },
  ]);
  await session.prompt("cert");
  expect(answered).toBeDefined();
  return answered!;
}

describe(`the tool ${CADDY_ROOT_CERTIFICATE_TOOL} in a real session`, () => {
  const caddyDir = () => join(agentDir, "caddy");
  const certFile = () => join(caddyDir(), "data", "pki", "authorities", "local", "root.crt");

  it("is offered while there is a setup, with no arguments", async () => {
    const session = await sessionWith(() => setupIn(caddyDir()));

    expect(session.getActiveToolNames()).toContain(CADDY_ROOT_CERTIFICATE_TOOL);
    const info = session.getAllTools().find((t) => t.name === CADDY_ROOT_CERTIFICATE_TOOL);
    expect(info?.description).toContain("root certificate");
    expect(Object.keys((info?.parameters as { properties?: object }).properties ?? {})).toEqual([]);
  });

  it("is not offered while there is no setup", async () => {
    const session = await sessionWith(() => undefined);

    expect(session.getActiveToolNames()).not.toContain(CADDY_ROOT_CERTIFICATE_TOOL);
    expect(session.getAllTools().map((t) => t.name)).not.toContain(CADDY_ROOT_CERTIFICATE_TOOL);
  });

  it("follows the setup on /reload, in both directions", async () => {
    let setup: CaddySetup | undefined;
    const session = await sessionWith(() => setup);
    expect(session.getActiveToolNames()).not.toContain(CADDY_ROOT_CERTIFICATE_TOOL);

    setup = setupIn(caddyDir());
    await session.reload();
    expect(session.getActiveToolNames()).toContain(CADDY_ROOT_CERTIFICATE_TOOL);

    setup = undefined;
    await session.reload();
    expect(session.getActiveToolNames()).not.toContain(CADDY_ROOT_CERTIFICATE_TOOL);
  });

  it("tells the model where the certificate was shown, with the note about the keys", async () => {
    const reveal = vi.fn(
      async (): Promise<RootCertificateResult> => ({ kind: "found", file: certFile() }),
    );
    const session = await sessionWith(() => setupIn(caddyDir()), reveal);

    const result = await callTool(session);

    expect(reveal).toHaveBeenCalledTimes(1);
    expect(result.isError).toBe(false);
    expect(result.text).toContain(`Showed ${certFile()} in the file manager on this PC`);
    expect(result.text).toContain("nothing reached it");
    expect(result.text).toContain(ROOT_CERTIFICATE_USE_NOTE);
    expect(result.text).toContain("Never hand root.key or intermediate.key");
    expect(result.text).toContain("renews that one every few hours");
  });

  it("tells the model to ask before starting Caddy when the certificate does not exist yet", async () => {
    const reveal = async (): Promise<RootCertificateResult> => ({
      kind: "missing",
      file: certFile(),
    });
    const session = await sessionWith(() => setupIn(caddyDir()), reveal);

    const result = await callTool(session);

    expect(result.isError).toBe(false);
    expect(result.text).toContain(`${certFile()} does not exist yet`);
    expect(result.text).toContain("Ask the user whether to start Caddy now");
    expect(result.text).toContain("Only when they say yes");
    expect(result.text).toContain("When they do not say yes, do not start Caddy");
    expect(result.text).not.toContain(ROOT_CERTIFICATE_USE_NOTE);
  });

  it.each([
    [
      "failed",
      { kind: "failed", file: "/c/root.crt", reason: "it is not a regular file" } as const,
      "Could not show Caddy's root certificate /c/root.crt: it is not a regular file",
    ],
    [
      "refused",
      {
        kind: "refused",
        level: "error",
        message: "The Caddy directory must be absolute.",
      } as const,
      "The Caddy directory must be absolute.",
    ],
  ])("reports an error to the model when the outcome is %s", async (_name, outcome, text) => {
    const session = await sessionWith(
      () => setupIn(caddyDir()),
      async () => outcome,
    );

    const result = await callTool(session);

    expect(result.isError).toBe(true);
    expect(result.text).toBe(text);
  });
});
