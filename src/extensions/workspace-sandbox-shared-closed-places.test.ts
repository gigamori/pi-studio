import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindExtensionContext } from "../vscode-platform.ts";

const holder = vi.hoisted(() => ({
  agentDir: "",
  folders: [] as { name: string; uri: { fsPath: string } }[],
  config: { "workspaceSandbox.shellReview": true } as Record<string, unknown>,
}));

vi.mock("vscode", () => ({
  workspace: {
    get workspaceFolders() {
      return holder.folders;
    },
    getConfiguration: () => ({
      get: (k: string, d?: unknown) => (k in holder.config ? holder.config[k] : d),
    }),
  },
  extensions: { getExtension: () => undefined },
}));

vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@earendil-works/pi-coding-agent")>()),
  getAgentDir: () => holder.agentDir,
}));

vi.mock("./shell-review.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./shell-review.ts")>()),
  reviewShellCommand: vi.fn(async () => undefined),
  fetchMsysMountInfo: vi.fn(async () => null),
}));

const { createWorkspaceSandboxExtension } = await import("./workspace-sandbox.ts");
const { reviewShellCommand } = await import("./shell-review.ts");
const { createSharedHostPolicy, sharedClosedDirectories } =
  await import("../core/shared-host-policy.ts");

let fixture: string;
let ws: string;
let agentDir: string;

beforeEach(() => {
  fixture = realpathSync(mkdtempSync(join(tmpdir(), "pi-shared-closed-")));
  ws = join(fixture, "workspace");
  agentDir = join(fixture, "agent");
  for (const dir of [ws, join(agentDir, "sessions")]) mkdirSync(dir, { recursive: true });
  holder.agentDir = agentDir;
  holder.folders = [{ name: "workspace", uri: { fsPath: ws } }];
  bindExtensionContext({ extensionUri: { fsPath: join(fixture, "extension") } } as never);
  vi.mocked(reviewShellCommand).mockClear();
});

afterEach(() => {
  rmSync(fixture, { recursive: true, force: true });
});

type Handler = (event: unknown, ctx: unknown) => Promise<unknown>;

function toolCall(options: Parameters<typeof createWorkspaceSandboxExtension>[0]) {
  const on = new Map<string, Handler>();
  createWorkspaceSandboxExtension(options)({
    on: (event: string, handler: Handler) => on.set(event, handler),
  } as never);
  return on.get("tool_call")!;
}

const ctx = () => ({
  cwd: ws,
  hasUI: false,
  sessionManager: { getSessionId: () => "session", getEntries: () => [] },
});

describe("the closed places a shared session's shell review checks", () => {
  it("passes the closed directories, the agent directory, the scratch root and .pi/mcp.json", async () => {
    const shared = join(agentDir, "pi-studio-web", "shared");
    const policy = createSharedHostPolicy(shared, {
      workspaceFolders: [ws],
      closedDirectories: sharedClosedDirectories({
        agentDir,
        caddyDir: join(fixture, "caddy"),
        sharedDataDir: shared,
        sessionDirs: [join(agentDir, "sessions")],
      }),
    });
    await toolCall({ sharedHost: policy })(
      { toolName: "bash", toolCallId: "call-1", input: { command: "cat a.txt" } },
      ctx(),
    );
    expect(reviewShellCommand).toHaveBeenCalledTimes(1);
    const options = vi.mocked(reviewShellCommand).mock.calls[0]![0];
    expect(options.sharedHost?.closedPlaces).toEqual([
      ...policy.closedDirectories!,
      agentDir,
      policy.scratchRoot!,
      join(ws, ".pi", "mcp.json"),
    ]);
  });

  it("passes no shared host outside a shared session", async () => {
    await toolCall({})(
      { toolName: "bash", toolCallId: "call-1", input: { command: "cat a.txt" } },
      ctx(),
    );
    expect(reviewShellCommand).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reviewShellCommand).mock.calls[0]![0].sharedHost).toBeUndefined();
  });
});
