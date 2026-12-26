import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryCredentialStore, fauxProvider } from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
  type AgentSession,
  type ExtensionContext,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { trackShellCommandPrefix, type ShellCommandPrefixSource } from "./shell-command-prefix.ts";

let root = "";
let cwd = "";
let agentDir = "";
let sessionDir = "";
let savedAgentDir: string | undefined;
let savedOffline: string | undefined;
const sessions: AgentSession[] = [];

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

async function removeTree(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt++) {
    rmSync(dir, { recursive: true, force: true });
    if (!existsSync(dir)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "shell-command-prefix-runtime-")));
  cwd = join(root, "work");
  agentDir = join(root, "agent");
  sessionDir = join(root, "sessions");
  for (const dir of [cwd, agentDir, sessionDir]) mkdirSync(dir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  savedOffline = process.env.PI_OFFLINE;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_OFFLINE = "1";
});

afterEach(async () => {
  for (const session of sessions.splice(0)) session.dispose();
  restoreEnv("PI_CODING_AGENT_DIR", savedAgentDir);
  restoreEnv("PI_OFFLINE", savedOffline);
  await removeTree(root);
});

interface Rig {
  session: AgentSession;
  settings: SettingsManager;
  trackers: ShellCommandPrefixSource[];
  starts: { instance: number; reason: string }[];
}

async function startRig(prefix: string): Promise<Rig> {
  const trackers: ShellCommandPrefixSource[] = [];
  const starts: { instance: number; reason: string }[] = [];
  const factory: ExtensionFactory = (pi) => {
    const instance = trackers.push(trackShellCommandPrefix(pi)) - 1;
    pi.on("session_start", (event) => {
      starts.push({ instance, reason: event.reason });
    });
  };
  const settings = SettingsManager.inMemory({ shellCommandPrefix: prefix });
  const faux = fauxProvider({
    provider: "faux",
    api: "faux-api",
    models: [{ id: "faux-a" }],
  });
  const services = await createAgentSessionServices({
    cwd,
    agentDir,
    settingsManager: settings,
    modelRuntime: await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      refreshOnCreate: false,
    }),
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories: [factory],
    },
  });
  services.modelRuntime.registerNativeProvider(faux.provider);
  const { session } = await createAgentSessionFromServices({
    services,
    model: faux.getModel(),
    sessionManager: SessionManager.create(cwd, sessionDir),
  });
  sessions.push(session);
  await session.bindExtensions({ mode: "rpc", onError: () => {} });
  return { session, settings, trackers, starts };
}

function prefixOf(rig: Rig, instance: number): string | undefined {
  const ctx = { sessionManager: rig.session.sessionManager } as unknown as ExtensionContext;
  return rig.trackers[instance]?.prefixFor(ctx);
}

describe("the shell command prefix a real session's guards judge", () => {
  it("keeps the prefix the runtime was built with when bindExtensions sends session_start again after the setting changed", async () => {
    const rig = await startRig("A");
    expect(prefixOf(rig, 0)).toBe("A");

    rig.settings.setShellCommandPrefix("B");
    expect(rig.session.settingsManager.getShellCommandPrefix()).toBe("B");
    await rig.session.bindExtensions({ mode: "rpc" });

    expect(rig.trackers).toHaveLength(1);
    expect(rig.starts).toEqual([
      { instance: 0, reason: "startup" },
      { instance: 0, reason: "startup" },
    ]);
    expect(prefixOf(rig, 0)).toBe("A");
  });

  it("takes the new prefix in the new extension instance that reload builds, at its session_start", async () => {
    const rig = await startRig("A");
    expect(prefixOf(rig, 0)).toBe("A");

    rig.settings.setShellCommandPrefix("B");
    await rig.session.reload();
    rig.settings.setShellCommandPrefix("C");

    expect(rig.trackers).toHaveLength(2);
    expect(rig.starts).toEqual([
      { instance: 0, reason: "startup" },
      { instance: 1, reason: "reload" },
    ]);
    expect(prefixOf(rig, 1)).toBe("B");
    expect(prefixOf(rig, 0)).toBe("A");
  });
});
