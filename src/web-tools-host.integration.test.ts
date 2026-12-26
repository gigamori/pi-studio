import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxProvider } from "@earendil-works/pi-ai/compat";
import {
  ModelRegistry,
  ModelRuntime,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
} from "@earendil-works/pi-coding-agent";
import { createPiClaudeAgentExtension } from "@gigamori/pi-claude-agent-sdk";
import { StudioWebTools } from "./web-tools-host.ts";

const WEB = ["claude_web_search", "claude_web_fetch"];

describe("StudioWebTools with the real claude-agent-sdk named factory", () => {
  let saved: { agentDir?: string; exe?: string };
  let root: string;

  beforeEach(() => {
    saved = { agentDir: process.env.PI_CODING_AGENT_DIR, exe: process.env.CLAUDE_CODE_EXECUTABLE };
    root = mkdtempSync(join(tmpdir(), "pi-studio-web-tools-"));
    process.env.PI_CODING_AGENT_DIR = join(root, "agent");
    process.env.CLAUDE_CODE_EXECUTABLE = join(root, "no-claude");
  });

  afterEach(() => {
    if (saved.agentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = saved.agentDir;
    if (saved.exe === undefined) delete process.env.CLAUDE_CODE_EXECUTABLE;
    else process.env.CLAUDE_CODE_EXECUTABLE = saved.exe;
    rmSync(root, { recursive: true, force: true });
  });

  async function mainSession() {
    const warnings: string[] = [];
    const runtime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const faux = fauxProvider({ provider: "faux" });
    runtime.registerNativeProvider(faux.provider);
    const web = new StudioWebTools((m) => warnings.push(m));
    const handle = web.newHandle();
    const cwd = mkdtempSync(join(root, "cwd-"));
    const services = await createAgentSessionServices({
      cwd,
      agentDir: join(root, "agent"),
      modelRuntime: runtime,
      resourceLoaderOptions: {
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        extensionFactories: [createPiClaudeAgentExtension({ webToolsPrepareHandle: handle })],
      },
    });
    web.registerServices(services, handle);
    expect(handle.receiver).toBeTypeOf("function");

    const sdkModel = new ModelRegistry(runtime)
      .getAll()
      .find((m) => m.provider === "pi-claude-agent-sdk")!;
    expect(sdkModel).toBeDefined();
    const sessionManager = SessionManager.inMemory(cwd);
    const { session } = await web.createSession({
      services,
      sessionManager,
      customTools: [],
      create: (customTools) =>
        createAgentSessionFromServices({ services, sessionManager, model: sdkModel, customTools }),
    });
    const activeWeb = () => session.getActiveToolNames().filter((n) => WEB.includes(n));
    return { warnings, faux, web, handle, sdkModel, sessionManager, session, activeWeb };
  }

  it("a main session on an SDK model gets both Web tools; the gate follows a model switch; release ends it", async () => {
    const { warnings, faux, web, sdkModel, sessionManager, session, activeWeb } =
      await mainSession();
    expect(session.getAllTools().map((t) => t.name)).toEqual(expect.arrayContaining(WEB));
    expect(activeWeb()).toEqual(WEB);

    session.agent.state.model = faux.getModel();
    web.gate(session);
    expect(activeWeb()).toEqual([]);

    session.agent.state.model = sdkModel;
    web.gateBySessionManager(sessionManager);
    expect(activeWeb()).toEqual(WEB);

    await web.release(session);
    session.agent.state.model = faux.getModel();
    web.gate(session);
    expect(activeWeb()).toEqual(WEB);
    expect(warnings).toEqual([]);
  });

  it("after a plain /reload the old-generation record keeps the delivered tools and still gates them", async () => {
    const { warnings, faux, web, handle, sdkModel, sessionManager, session, activeWeb } =
      await mainSession();
    const firstReceiver = handle.receiver;
    const delivered = WEB.map((name) => session.getToolDefinition(name));

    await session.reload();

    expect(handle.receiver).toBeTypeOf("function");
    expect(handle.receiver).not.toBe(firstReceiver);
    expect(WEB.map((name) => session.getToolDefinition(name))).toEqual(delivered);
    expect(WEB.map((name, i) => session.getToolDefinition(name) === delivered[i])).toEqual([
      true,
      true,
    ]);

    session.agent.state.model = faux.getModel();
    web.gate(session);
    expect(activeWeb()).toEqual([]);

    session.agent.state.model = sdkModel;
    web.gateBySessionManager(sessionManager);
    expect(activeWeb()).toEqual(WEB);
    expect(warnings).toEqual([]);
  });
});
