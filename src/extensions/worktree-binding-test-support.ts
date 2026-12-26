import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { WORKTREE_BINDING_CUSTOM_TYPE } from "./worktree-binding-core.ts";

// Shared by the worktree-binding tests that build real git fixtures and real pi sessions.

export function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

export function writeText(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

export async function removeTree(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt++) {
    rmSync(dir, { recursive: true, force: true });
    if (!existsSync(dir)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  git(dir, "config", "core.autocrlf", "false");
  writeText(join(dir, "a.txt"), "one\n");
  writeText(join(dir, "src", "a.ts"), "export const a = 1;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "first");
}

export function addWorktree(repo: string, dir: string, branch: string): string {
  mkdirSync(dirname(dir), { recursive: true });
  git(repo, "worktree", "add", "-q", "-b", branch, dir);
  return realpathSync(dir);
}

export interface Fixture {
  /** R: the session's own cwd (not a repository). */
  root: string;
  /** The main checkout, inside R. */
  main: string;
  /** B: a linked worktree of `main`. */
  b: string;
  /** Another linked worktree of `main`. */
  t2: string;
  /** A different repository, inside R. */
  other: string;
  /** A plain directory inside R. */
  projects: string;
  agentDir: string;
  commonDir: string;
}

export function makeFixture(prefix = "worktree-binding-"): Fixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  const main = join(root, "m");
  initRepo(main);
  const b = addWorktree(main, join(root, "wt", "b"), "b");
  const t2 = addWorktree(main, join(root, "wt", "t2"), "t2");
  const other = join(root, "other");
  initRepo(other);
  const projects = join(root, "_projects");
  writeText(join(projects, "note.md"), "note\n");
  const agentDir = join(root, "agent");
  mkdirSync(agentDir, { recursive: true });
  return {
    root,
    main: realpathSync(main),
    b,
    t2,
    other: realpathSync(other),
    projects: realpathSync(projects),
    agentDir,
    commonDir: realpathSync(join(main, ".git")),
  };
}

export type BindingData = { root: string; commonDir: string } | { root: null };

export interface RigOptions {
  cwd: string;
  agentDir: string;
  factories: ExtensionFactory[];
  tools?: string[];
  binding?: BindingData;
  sessionManager?: SessionManager;
  systemPrompts?: string[];
}

export interface ToolOutcome {
  id: string;
  text: string;
  isError: boolean;
}

export interface Rig {
  session: AgentSession;
  faux: ReturnType<typeof fauxProvider>;
  errors: string[];
  call(name: string, args: Record<string, unknown>): Promise<ToolOutcome>;
  calls(specs: { name: string; args: Record<string, unknown> }[]): Promise<ToolOutcome[]>;
  dispose(): void;
}

export const ALL_TOOLS = ["read", "write", "edit", "grep", "find", "ls", "bash", "powershell"];

export async function startRig(options: RigOptions): Promise<Rig> {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-a" }] });
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  const services = await createAgentSessionServices({
    cwd: options.cwd,
    agentDir: options.agentDir,
    modelRuntime: runtime,
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories: options.factories,
    },
  });
  const sessionManager = options.sessionManager ?? SessionManager.inMemory(options.cwd);
  if (options.binding) {
    sessionManager.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, options.binding);
  }
  const { session } = await createAgentSessionFromServices({
    services,
    model: faux.getModel(),
    sessionManager,
    tools: options.tools ?? ALL_TOOLS,
  });
  const errors: string[] = [];
  await session.bindExtensions({
    mode: "rpc",
    onError: (error) => {
      errors.push(`${error.event}: ${error.error}`);
    },
  });
  let counter = 0;
  const calls = async (
    specs: { name: string; args: Record<string, unknown> }[],
  ): Promise<ToolOutcome[]> => {
    const ids = specs.map(() => `call-${++counter}`);
    faux.setResponses([
      fauxAssistantMessage(
        specs.map((spec, index) =>
          fauxToolCall(spec.name, spec.args as never, { id: ids[index]! }),
        ),
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("done"),
    ]);
    await session.prompt("go");
    return ids.map((id) => {
      const message = session.messages.find(
        (entry: any) => entry.role === "toolResult" && entry.toolCallId === id,
      ) as any;
      return {
        id,
        text: ((message?.content ?? []) as { type: string; text?: string }[])
          .map((block) => (block.type === "text" ? (block.text ?? "") : ""))
          .join("\n"),
        isError: message?.isError === true,
      };
    });
  };
  return {
    session,
    faux,
    errors,
    call: async (name, args) => (await calls([{ name, args }]))[0]!,
    calls,
    dispose: () => session.dispose(),
  };
}

/** A factory that records every `tool_call` input after the guard rewrote it. */
export function recorder(
  seen: { toolName: string; input: Record<string, unknown> }[],
): ExtensionFactory {
  return (pi) => {
    pi.on("tool_call", (event) => {
      seen.push({
        toolName: event.toolName,
        input: { ...(event.input as Record<string, unknown>) },
      });
      return undefined;
    });
  };
}
