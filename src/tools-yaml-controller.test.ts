import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import * as nodeOs from "node:os";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    writeFileSync: vi.fn(actual.writeFileSync),
    renameSync: vi.fn(actual.renameSync),
    unlinkSync: vi.fn(actual.unlinkSync),
  };
});

vi.mock("vscode", () => ({
  window: { showWarningMessage: vi.fn(), showErrorMessage: vi.fn() },
  workspace: { getConfiguration: () => ({ get: () => true, update: async () => {} }) },
  commands: { executeCommand: vi.fn() },
  ConfigurationTarget: { Global: 1 },
}));

let mockProjectTrusted = true;
vi.mock("./project-trust.ts", () => ({
  getProjectTrust: () => mockProjectTrusted,
}));

let mockAgentDir = "";
vi.mock("@earendil-works/pi-coding-agent", () => ({
  getAgentDir: () => mockAgentDir,
}));

const vscode = await import("vscode");
await import("./vscode-platform.ts");
const { ToolsYamlController } = await import("./tools-yaml-controller.ts");
import type { ToolsYamlHost } from "./tools-yaml-controller.ts";

function makeController(opts?: {
  sessionCwd?: string;
  streaming?: boolean;
  busy?: boolean;
  originSessions?: Record<string, { sessionId: string; isStreaming: boolean }>;
}) {
  const posted: any[] = [];
  const targets: any[] = [];
  const store = new Map<string, unknown>();
  const reloadSession = vi.fn(async () => {});
  const host = {
    postEvent: (t: any, e: any) => {
      targets.push(t);
      posted.push(e);
    },
    activeEntry: undefined,
    sessionRegistry: new Map(),
    workspaceState: {
      get: (k: string) => store.get(k),
      update: async (k: string, v: unknown) => {
        if (v === undefined) store.delete(k);
        else store.set(k, v);
      },
      keys: () => [...store.keys()],
    },
    pushState: vi.fn(),
    pushMessages: vi.fn(),
    pushTabs: vi.fn(),
    activeSession: opts?.streaming
      ? { isStreaming: true }
      : opts?.busy
        ? { isStreaming: false }
        : undefined,
    isSessionBusy: (session?: { isStreaming: boolean }) =>
      !!session && (session.isStreaming || !!opts?.busy),
    sessionCwd: opts?.sessionCwd ?? "",
    originSession: (origin: string) => opts?.originSessions?.[origin],
    reloadSession,
  } as unknown as ToolsYamlHost;
  return {
    controller: new ToolsYamlController(host) as any,
    posted,
    targets,
    store,
    reloadSession,
  };
}

let tmpDir: string;
let agentDir: string;
beforeEach(() => {
  tmpDir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "pi-tools-yaml-test-"));
  agentDir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "pi-tools-yaml-agentdir-"));
  mockProjectTrusted = true;
  mockAgentDir = agentDir;
});
afterEach(() => {
  nodeFs.rmSync(tmpDir, { recursive: true, force: true });
  nodeFs.rmSync(agentDir, { recursive: true, force: true });
});

function writeYaml(content: string): string {
  const p = nodePath.join(tmpDir, "tools.yaml");
  nodeFs.writeFileSync(p, content, "utf-8");
  return p;
}

describe("readToolEntries", () => {
  it("returns [] for a non-array yaml document", () => {
    const { controller } = makeController();
    const p = writeYaml("foo: bar\n");
    expect(controller.readToolEntries(p)).toEqual([]);
  });

  it("skips entries with no name and defaults description to empty", () => {
    const { controller } = makeController();
    const p = writeYaml(["- description: orphan (no name)", "- name: foo"].join("\n") + "\n");
    expect(controller.readToolEntries(p)).toEqual([
      { name: "foo", description: "", enabled: true },
    ]);
  });

  it("treats enabled as on unless it is explicitly false", () => {
    const { controller } = makeController();
    const p = writeYaml(
      ["- name: on_default", "- name: off_explicit", "  enabled: false"].join("\n") + "\n",
    );
    expect(controller.readToolEntries(p)).toEqual([
      { name: "on_default", description: "", enabled: true },
      { name: "off_explicit", description: "", enabled: false },
    ]);
  });
});

describe("applyToolChanges", () => {
  it("round-trips: sets enabled:false when disabling, removes the field when enabling", () => {
    const { controller } = makeController();
    const p = writeYaml(["- name: foo", "- name: bar", "  enabled: false"].join("\n") + "\n");
    controller.applyToolChanges(p, [
      { name: "foo", enabled: false },
      { name: "bar", enabled: true },
    ]);
    expect(controller.readToolEntries(p)).toEqual([
      { name: "foo", description: "", enabled: false },
      { name: "bar", description: "", enabled: true },
    ]);
  });

  it("writes the tmp file next to the target yaml, not under os.tmpdir() (adjacency, B3-1)", () => {
    const { controller } = makeController();
    const p = writeYaml(["- name: foo"].join("\n") + "\n");
    controller.applyToolChanges(p, [{ name: "foo", enabled: false }]);
    const tmpArg = vi.mocked(nodeFs.writeFileSync).mock.calls.at(-1)?.[0] as string;
    expect(nodePath.dirname(tmpArg)).toBe(nodePath.dirname(p));
    expect(nodePath.dirname(tmpArg)).not.toBe(nodeOs.tmpdir());
  });
});

function writeProjectYaml(sessionCwd: string): string {
  const dir = nodePath.join(sessionCwd, ".pi");
  nodeFs.mkdirSync(dir, { recursive: true });
  const p = nodePath.join(dir, "tools.yaml");
  nodeFs.writeFileSync(p, "- name: shelltool\n  command: echo hi\n", "utf-8");
  return p;
}

describe("project-scope tools.yaml (unified project-trust gate)", () => {
  it("surfaces a project-scope tools.yaml when the workspace is trusted", () => {
    writeProjectYaml(tmpDir);
    const { controller, posted } = makeController({ sessionCwd: tmpDir });
    controller.pushToolList();
    const ev = posted.at(-1);
    expect(ev.kind).toBe("tool_list");
    expect(ev.scope).toBe("project");
    expect(ev.yamlPath).toBe(nodePath.join(tmpDir, ".pi", "tools.yaml"));
    expect(ev.tools).toEqual([{ name: "shelltool", description: "", enabled: true }]);
    expect("trusted" in ev).toBe(false);
  });

  it("withholds the project tools.yaml when the workspace is untrusted (Gate B)", () => {
    writeProjectYaml(tmpDir);
    mockProjectTrusted = false;
    const { controller, posted } = makeController({ sessionCwd: tmpDir });
    controller.pushToolList();
    const ev = posted.at(-1);
    expect(ev.kind).toBe("tool_list");
    expect(ev.scope).toBe("none");
    expect(ev.yamlPath).not.toBe(nodePath.join(tmpDir, ".pi", "tools.yaml"));
  });
});

describe("getAgentDir() global fallback (C2)", () => {
  function writeGlobalYaml(): string {
    const p = nodePath.join(agentDir, "tools.yaml");
    nodeFs.writeFileSync(p, "- name: globaltool\n  command: echo hi\n", "utf-8");
    return p;
  }

  it("reads tools.yaml from getAgentDir() when no project file exists", () => {
    const p = writeGlobalYaml();
    const { controller, posted } = makeController({ sessionCwd: tmpDir });
    controller.pushToolList();
    const ev = posted.at(-1);
    expect(ev.kind).toBe("tool_list");
    expect(ev.scope).toBe("global");
    expect(ev.yamlPath).toBe(p);
    expect(ev.tools).toEqual([{ name: "globaltool", description: "", enabled: true }]);
  });

  it("prefers the trusted project file over the getAgentDir() global file", () => {
    writeProjectYaml(tmpDir);
    writeGlobalYaml();
    const { controller, posted } = makeController({ sessionCwd: tmpDir });
    controller.pushToolList();
    const ev = posted.at(-1);
    expect(ev.scope).toBe("project");
    expect(ev.tools).toEqual([{ name: "shelltool", description: "", enabled: true }]);
  });

  it("falls through to the getAgentDir() global file when the workspace is untrusted (Gate B)", () => {
    writeProjectYaml(tmpDir);
    const p = writeGlobalYaml();
    mockProjectTrusted = false;
    const { controller, posted } = makeController({ sessionCwd: tmpDir });
    controller.pushToolList();
    const ev = posted.at(-1);
    expect(ev.scope).toBe("global");
    expect(ev.yamlPath).toBe(p);
    expect(ev.tools).toEqual([{ name: "globaltool", description: "", enabled: true }]);
  });
});

describe("busy-session guard", () => {
  const SETTINGS_WARNING =
    "Cannot change tool settings while streaming — wait for the response to finish.";
  const CHANGES_WARNING =
    "Cannot apply tool changes while streaming — wait for the response to finish.";

  const warnings = () =>
    vi.mocked(vscode.window.showWarningMessage).mock.calls.map((call) => call[0]);

  beforeEach(() => {
    vi.mocked(vscode.window.showWarningMessage).mockClear();
  });

  it("G9: enableFeatureAndReload is refused while the session is busy and isStreaming is false", async () => {
    const { controller, reloadSession } = makeController({ busy: true });

    await controller.enableFeatureAndReload();

    expect.soft(warnings()).toEqual([SETTINGS_WARNING]);
    expect.soft(reloadSession).not.toHaveBeenCalled();
  });

  it("G9: control arm -- enableFeatureAndReload reloads when the session is idle", async () => {
    const { controller, reloadSession } = makeController({ sessionCwd: tmpDir });
    (controller as any).host.activeSession = { isStreaming: false };

    await controller.enableFeatureAndReload();

    expect.soft(warnings()).toEqual([]);
    expect.soft(reloadSession).toHaveBeenCalledTimes(1);
  });

  it("G9: applyChangesAndReload is refused while the session is busy and isStreaming is false", async () => {
    const yamlPath = writeProjectYaml(tmpDir);
    const before = nodeFs.readFileSync(yamlPath, "utf-8");
    const { controller, reloadSession } = makeController({ sessionCwd: tmpDir, busy: true });

    await controller.applyChangesAndReload([{ name: "shelltool", enabled: false }]);

    expect.soft(warnings()).toEqual([CHANGES_WARNING]);
    expect.soft(nodeFs.readFileSync(yamlPath, "utf-8")).toBe(before);
    expect.soft(reloadSession).not.toHaveBeenCalled();
  });

  it("G9: control arm -- applyChangesAndReload writes and reloads when the session is idle", async () => {
    const yamlPath = writeProjectYaml(tmpDir);
    const before = nodeFs.readFileSync(yamlPath, "utf-8");
    const { controller, reloadSession } = makeController({ sessionCwd: tmpDir });
    (controller as any).host.activeSession = { isStreaming: false };

    await controller.applyChangesAndReload([{ name: "shelltool", enabled: false }]);

    expect.soft(warnings()).toEqual([]);
    expect.soft(nodeFs.readFileSync(yamlPath, "utf-8")).not.toBe(before);
    expect.soft(reloadSession).toHaveBeenCalledTimes(1);
  });
});

describe("the face that sent a tools command", () => {
  beforeEach(() => {
    vi.mocked(vscode.window.showWarningMessage).mockClear();
  });

  it("gets the tool list itself; the palette's Manage Tools still sends it to the active face", async () => {
    const { controller, targets } = makeController({ sessionCwd: tmpDir });

    controller.openPanel("page-1");
    await controller.manageTools();

    expect(targets).toEqual([{ to: "surface", surfaceId: "page-1" }, { to: "activeSurface" }]);
  });

  it("reloads the session that face shows after applying the changes, and answers that face", async () => {
    writeProjectYaml(tmpDir);
    const { controller, reloadSession, targets } = makeController({
      sessionCwd: tmpDir,
      originSessions: { "page-1": { sessionId: "session-B", isStreaming: false } },
    });

    await controller.applyChangesAndReload([{ name: "shelltool", enabled: false }], "page-1");

    expect(reloadSession).toHaveBeenCalledWith("session-B");
    expect(targets).toEqual([{ to: "surface", surfaceId: "page-1" }]);
  });

  it("refuses while the session that face shows is answering, though the active one is idle", async () => {
    const { controller, reloadSession } = makeController({
      sessionCwd: tmpDir,
      originSessions: { "page-1": { sessionId: "session-B", isStreaming: true } },
    });

    await controller.enableFeatureAndReload("page-1");

    expect(reloadSession).not.toHaveBeenCalled();
    expect(vi.mocked(vscode.window.showWarningMessage)).toHaveBeenCalledTimes(1);
  });
});
