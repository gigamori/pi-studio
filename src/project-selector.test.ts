import { beforeEach, describe, expect, it, vi } from "vitest";

const read = vi.hoisted(() => vi.fn());
const readWorkspace = vi.hoisted(() => vi.fn());
const env = vi.hoisted(() => ({ folders: [] as { fsPath: string }[], taskflow: true }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    readFileSync: (path: any, ...args: any[]) =>
      String(path).includes("_state")
        ? read(path, ...args)
        : (fs.readFileSync as any)(path, ...args),
  };
});
vi.mock("./core/platform.ts", () => ({
  platform: () => ({
    workspace: { folders: () => env.folders, readFile: readWorkspace },
    config: { getConfiguration: () => ({ get: () => env.taskflow }) },
  }),
}));
const { ProjectSelector } = await import("./project-selector.ts");
import type { ProjectSelectorHost } from "./project-selector.ts";

function setup(
  taskflowStateDir?: string,
  readProjectIndex?: ProjectSelectorHost["readProjectIndex"],
) {
  const posted: any[] = [];
  const sessionRegistry = new Map<string, any>([
    ["a", {}],
    ["b", {}],
  ]);
  const inputViaWebView = vi.fn();
  const host = {
    postEvent: (target: any, event: any) => posted.push({ target, event }),
    sessionRegistry,
    inputViaWebView,
    taskflowStateDir,
    readProjectIndex,
  } as unknown as ProjectSelectorHost;
  return { selector: new ProjectSelector(host), posted, sessionRegistry, inputViaWebView };
}

beforeEach(() => {
  read.mockReset();
  readWorkspace.mockReset();
  env.folders = [{ fsPath: "/path/to/workspace" }];
  env.taskflow = true;
});

const missing = () => {
  throw Object.assign(new Error("missing"), { code: "ENOENT" });
};

describe("project list access", () => {
  it("publishes permitted names and never falls back to the workspace index on refusal", async () => {
    const readProjectIndex = vi.fn().mockReturnValueOnce("| allowed | description | target |");
    const { selector, posted } = setup("/separate/shared_state", readProjectIndex);
    readWorkspace.mockResolvedValue(Buffer.from("| owner | description | target |"));
    const target = { to: "session", sessionId: "a" } as const;
    await selector.loadProjectIndex();
    selector.pushProjectList(target, "a");
    expect(posted.at(-1).event.projects).toEqual(["allowed"]);
    await selector.loadProjectIndex();
    selector.pushProjectList(target, "a");
    expect(posted.at(-1).event.projects).toEqual([]);
    expect(readWorkspace).not.toHaveBeenCalled();
  });
});

describe("per-session confirmed projects", () => {
  it("reads state from the shared host only and does not fall back to owner state", () => {
    const { selector } = setup("/separate/shared_state");
    read.mockImplementation((path: string) =>
      path.includes("shared_state") && path.endsWith("a.json")
        ? JSON.stringify({ project: "alpha" })
        : path.includes("_projects")
          ? JSON.stringify({ project: "owner" })
          : missing(),
    );
    expect(selector.resolutionFor("a")).toMatchObject({ resolvedProject: "alpha" });
    expect(selector.resolutionFor("b")).toMatchObject({ stateStatus: "missing" });
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("does not inherit another session when a state file is missing", () => {
    const { selector } = setup();
    selector.applyResolvedProject("a", "alpha");
    read.mockImplementation(() => {
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    });
    expect(selector.resolutionFor("b")).toMatchObject({
      sessionId: "b",
      resolvedProject: "",
      stateStatus: "missing",
    });
    expect(selector.resolutionFor("a").resolvedProject).toBe("alpha");
  });

  it.each(["alpha", ""])('restores the persisted project "%s"', (project) => {
    const { selector } = setup();
    read.mockReturnValue(JSON.stringify({ project }));
    selector.register("a");
    expect(selector.resolutionFor("a")).toMatchObject({
      resolvedProject: project,
      stateStatus: "known",
    });
  });

  it.each(["bad json", '{"project":42}', "{}"])(
    "reports malformed state without borrowing another project: %s",
    (text) => {
      const { selector } = setup();
      selector.applyResolvedProject("a", "alpha");
      read.mockReturnValue(text);
      expect(selector.resolutionFor("b")).toMatchObject({
        resolvedProject: null,
        stateStatus: "error",
      });
    },
  );

  it("keeps this session's last confirmed project after a read error", () => {
    const { selector, posted } = setup();
    selector.applyResolvedProject("b", "beta");
    read.mockImplementation(() => {
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    });
    selector.restoreProjectFromState("b", { to: "session", sessionId: "b" });
    expect(selector.resolutionFor("b")).toMatchObject({
      resolvedProject: "beta",
      stateStatus: "error",
    });
    expect(posted.at(-1).event.kind).toBe("notice");
  });

  it("accepts creating owners but ignores a retired owner's late callback", () => {
    const { selector } = setup();
    selector.applyResolvedProject("creating", "alpha");
    expect(selector.resolutionFor("creating").resolvedProject).toBe("alpha");
    selector.forget("creating");
    selector.applyResolvedProject("creating", "late");
    read.mockReturnValue('{"project":"resumed"}');
    selector.register("creating");
    expect(selector.resolutionFor("creating").resolvedProject).toBe("resumed");
  });

  it("returns a creation result only to its requester without confirming it", async () => {
    const { selector, inputViaWebView, posted } = setup();
    selector.applyResolvedProject("a", "alpha");
    inputViaWebView.mockResolvedValue("new-project");
    await selector.createInteractive("a", "face-a", "request-a");
    expect(selector.resolutionFor("a").resolvedProject).toBe("alpha");
    expect(posted.at(-1)).toEqual({
      target: { to: "surface", surfaceId: "face-a" },
      event: {
        kind: "project_created",
        sessionId: "a",
        requestId: "request-a",
        project: "new-project",
      },
    });
  });
});

describe("a session's confirmed project across its life", () => {
  it("is not served from the cache once the session was forgotten", () => {
    const { selector } = setup();
    selector.applyResolvedProject("a", "alpha");
    selector.forget("a");
    read.mockImplementation(missing);
    expect(selector.resolutionFor("a")).toMatchObject({
      resolvedProject: "",
      stateStatus: "missing",
    });
  });

  it("ignores a late callback for a forgotten session and for every session after clear", () => {
    const { selector } = setup();
    read.mockImplementation(missing);
    selector.forget("a");
    selector.applyResolvedProject("a", "late");
    expect(selector.resolutionFor("a").stateStatus).toBe("missing");
    selector.applyResolvedProject("b", "beta");
    selector.clear();
    selector.applyResolvedProject("b", "late");
    expect(selector.resolutionFor("b")).toMatchObject({
      resolvedProject: "",
      stateStatus: "missing",
    });
  });

  it("accepts callbacks again once the session is registered or restored", () => {
    const { selector } = setup();
    read.mockImplementation(missing);
    selector.forget("a");
    selector.register("a");
    selector.applyResolvedProject("a", "alpha");
    expect(selector.resolutionFor("a").resolvedProject).toBe("alpha");
    selector.forget("b");
    selector.restoreProjectFromState("b", { to: "session", sessionId: "b" });
    selector.applyResolvedProject("b", "beta");
    expect(selector.resolutionFor("b").resolvedProject).toBe("beta");
  });
});

describe("what the selector says when the state cannot be read", () => {
  it("ends in error, not in loading, when there is no workspace folder", () => {
    const { selector } = setup();
    env.folders = [];
    expect(selector.resolutionFor("a")).toMatchObject({
      resolvedProject: null,
      stateStatus: "error",
    });
  });

  it("posts the notice for an unreadable state only while taskflow is on", () => {
    const { selector, posted } = setup();
    read.mockImplementation(() => {
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    });
    env.taskflow = false;
    selector.restoreProjectFromState("a", { to: "session", sessionId: "a" });
    expect(posted.map((p) => p.event.kind)).toEqual(["project_list"]);
  });

  it("does not repeat the notice when the read that fails again follows a history", () => {
    const { selector, posted } = setup();
    read.mockImplementation(() => {
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    });
    const target = { to: "session", sessionId: "a" } as const;
    selector.restoreProjectFromState("a", target);
    selector.restoreProjectFromState("a", target);
    expect(posted.filter((p) => p.event.kind === "notice")).toHaveLength(1);
  });

  it("posts no notice for a session with no saved state", () => {
    const { selector, posted } = setup();
    read.mockImplementation(missing);
    selector.restoreProjectFromState("a", { to: "session", sessionId: "a" });
    expect(posted.map((p) => p.event.kind)).toEqual(["project_list"]);
  });
});
