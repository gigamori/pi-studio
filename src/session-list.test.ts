import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "@earendil-works/pi-coding-agent";

const listMock = vi.fn();
const listAllMock = vi.fn();
vi.mock("@earendil-works/pi-coding-agent", () => ({
  SessionManager: {
    list: (...args: unknown[]) => listMock(...args),
    listAll: (...args: unknown[]) => listAllMock(...args),
  },
}));

const {
  resolveFlatSessionDir,
  resolveConfiguredSessionDir,
  resolveSessionDirs,
  mergeSessionLists,
  listSessionsUnion,
  listAllSessionsUnion,
} = await import("./session-list.ts");

function makeInfo(id: string, modifiedIso: string, cwd = ""): SessionInfo {
  return {
    path: `/sessions/${id}.jsonl`,
    id,
    cwd,
    created: new Date(modifiedIso),
    modified: new Date(modifiedIso),
    messageCount: 1,
    firstMessage: `msg-${id}`,
    allMessagesText: `msg-${id}`,
  };
}

describe("mergeSessionLists", () => {
  it("dedupes by id, primary winning the collision", () => {
    const primary = [makeInfo("a", "2026-07-01T00:00:00Z", "primary-cwd")];
    const secondary = [makeInfo("a", "2026-07-01T00:00:00Z", "secondary-cwd")];
    const merged = mergeSessionLists(primary, secondary);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.cwd).toBe("primary-cwd");
  });

  it("re-sorts by modified descending — concatenation order alone would be wrong", () => {
    const primary = [makeInfo("old", "2026-01-01T00:00:00Z")];
    const secondary = [
      makeInfo("newest", "2026-07-01T00:00:00Z"),
      makeInfo("mid", "2026-03-01T00:00:00Z"),
    ];
    const merged = mergeSessionLists(primary, secondary);
    expect(merged.map((s) => s.id)).toEqual(["newest", "mid", "old"]);
  });

  it("handles an empty side on either end", () => {
    const one = [makeInfo("a", "2026-01-01T00:00:00Z")];
    expect(mergeSessionLists(one, [])).toEqual(one);
    expect(mergeSessionLists([], one)).toEqual(one);
    expect(mergeSessionLists([], [])).toEqual([]);
  });
});

describe("resolveFlatSessionDir", () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.PI_CODING_AGENT_SESSION_DIR;
    delete process.env.PI_CODING_AGENT_SESSION_DIR;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = saved;
  });

  it("is undefined when unset", () => {
    expect(resolveFlatSessionDir()).toBeUndefined();
  });

  it("treats a blank value as unset", () => {
    process.env.PI_CODING_AGENT_SESSION_DIR = "   ";
    expect(resolveFlatSessionDir()).toBeUndefined();
  });

  it("resolves an absolute value", () => {
    process.env.PI_CODING_AGENT_SESSION_DIR = join(homedir(), "flatstore");
    expect(resolveFlatSessionDir()).toBe(join(homedir(), "flatstore"));
  });

  it("expands a leading '~'", () => {
    process.env.PI_CODING_AGENT_SESSION_DIR = "~/flatsessions";
    expect(resolveFlatSessionDir()).toBe(join(homedir(), "flatsessions"));
  });
});

describe("resolveConfiguredSessionDir", () => {
  const base = join(homedir(), "workspace");

  it("is undefined without a settings manager or without a value", () => {
    expect(resolveConfiguredSessionDir(undefined, base)).toBeUndefined();
    expect(resolveConfiguredSessionDir({ getSessionDir: () => undefined }, base)).toBeUndefined();
    expect(resolveConfiguredSessionDir({ getSessionDir: () => "  " }, base)).toBeUndefined();
  });

  it("keeps an absolute value as is", () => {
    const abs = join(homedir(), "cli-sessions");
    expect(resolveConfiguredSessionDir({ getSessionDir: () => abs }, base)).toBe(abs);
  });

  it("resolves a relative value against the given base, not the process cwd", () => {
    expect(resolveConfiguredSessionDir({ getSessionDir: () => ".pi-sessions" }, base)).toBe(
      resolve(base, ".pi-sessions"),
    );
  });

  it("treats a throwing getter as unset", () => {
    const broken = {
      getSessionDir: () => {
        throw new Error("malformed settings value");
      },
    };
    expect(resolveConfiguredSessionDir(broken, base)).toBeUndefined();
  });
});

describe("resolveSessionDirs", () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.PI_CODING_AGENT_SESSION_DIR;
    delete process.env.PI_CODING_AGENT_SESSION_DIR;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = saved;
  });

  it("is empty when neither the env dir nor the settings dir is set", () => {
    expect(resolveSessionDirs()).toEqual([]);
  });

  it("lists the settings dir alone when the env is unset", () => {
    const settingsDir = join(homedir(), "from-settings");
    expect(resolveSessionDirs(settingsDir)).toEqual([settingsDir]);
  });

  it("puts the env dir ahead of the settings dir", () => {
    const flatDir = join(homedir(), "from-env");
    const settingsDir = join(homedir(), "from-settings");
    process.env.PI_CODING_AGENT_SESSION_DIR = flatDir;
    expect(resolveSessionDirs(settingsDir)).toEqual([flatDir, settingsDir]);
  });

  it("reads a directory once when the env and the settings name the same one", () => {
    const shared = join(homedir(), "shared-sessions");
    process.env.PI_CODING_AGENT_SESSION_DIR = shared;
    expect(resolveSessionDirs(shared)).toEqual([shared]);
  });
});

describe("listSessionsUnion", () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.PI_CODING_AGENT_SESSION_DIR;
    delete process.env.PI_CODING_AGENT_SESSION_DIR;
    listMock.mockReset();
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = saved;
  });

  it("regression: flat dir unset calls plain list(cwd) once and returns it verbatim", async () => {
    const plain = [makeInfo("a", "2026-01-01T00:00:00Z")];
    listMock.mockResolvedValueOnce(plain);
    const result = await listSessionsUnion("/repo");
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(listMock).toHaveBeenCalledWith("/repo");
    expect(result).toBe(plain);
  });

  it("flat dir set: calls list(cwd, flatDir) AND list(cwd), then merges", async () => {
    const flatDir = join(homedir(), "flatstore");
    process.env.PI_CODING_AGENT_SESSION_DIR = flatDir;
    const fromFlat = [makeInfo("flat-only", "2026-07-01T00:00:00Z")];
    const fromDefault = [makeInfo("default-only", "2026-01-01T00:00:00Z")];
    listMock.mockImplementation(async (cwd: string, sessionDir?: string) =>
      sessionDir === flatDir ? fromFlat : fromDefault,
    );
    const result = await listSessionsUnion("/repo");
    expect(listMock).toHaveBeenCalledWith("/repo", flatDir);
    expect(listMock).toHaveBeenCalledWith("/repo");
    expect(result.map((s) => s.id)).toEqual(["flat-only", "default-only"]);
  });

  it("settings dir set, env unset: calls list(cwd, settingsDir) AND list(cwd), then merges", async () => {
    const settingsDir = join(homedir(), "from-settings");
    const fromSettings = [makeInfo("settings-only", "2026-07-01T00:00:00Z")];
    const fromDefault = [makeInfo("default-only", "2026-01-01T00:00:00Z")];
    listMock.mockImplementation(async (cwd: string, sessionDir?: string) =>
      sessionDir === settingsDir ? fromSettings : fromDefault,
    );
    const result = await listSessionsUnion("/repo", settingsDir);
    expect(listMock).toHaveBeenCalledTimes(2);
    expect(listMock).toHaveBeenCalledWith("/repo", settingsDir);
    expect(listMock).toHaveBeenCalledWith("/repo");
    expect(result.map((s) => s.id)).toEqual(["settings-only", "default-only"]);
  });

  it("the same session id in all three dirs resolves to the env copy, then settings, then default", async () => {
    const flatDir = join(homedir(), "from-env");
    const settingsDir = join(homedir(), "from-settings");
    process.env.PI_CODING_AGENT_SESSION_DIR = flatDir;
    const bySource = new Map<string | undefined, string>([
      [flatDir, "env-copy"],
      [settingsDir, "settings-copy"],
      [undefined, "default-copy"],
    ]);
    listMock.mockImplementation(async (cwd: string, sessionDir?: string) => [
      makeInfo("same-id", "2026-03-01T00:00:00Z", bySource.get(sessionDir)),
    ]);
    const all = await listSessionsUnion("/repo", settingsDir);
    expect(all.map((s) => s.cwd)).toEqual(["env-copy"]);

    delete process.env.PI_CODING_AGENT_SESSION_DIR;
    const noEnv = await listSessionsUnion("/repo", settingsDir);
    expect(noEnv.map((s) => s.cwd)).toEqual(["settings-copy"]);
  });

  it("settings dir equal to the env dir is read once", async () => {
    const shared = join(homedir(), "shared-sessions");
    process.env.PI_CODING_AGENT_SESSION_DIR = shared;
    listMock.mockResolvedValue([]);
    await listSessionsUnion("/repo", shared);
    expect(listMock).toHaveBeenCalledTimes(2);
  });

  it("settings dir omitted behaves exactly as before", async () => {
    const plain = [makeInfo("a", "2026-01-01T00:00:00Z")];
    listMock.mockResolvedValueOnce(plain);
    const result = await listSessionsUnion("/repo", undefined);
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(listMock).toHaveBeenCalledWith("/repo");
    expect(result).toBe(plain);
  });
});

describe("listAllSessionsUnion", () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.PI_CODING_AGENT_SESSION_DIR;
    delete process.env.PI_CODING_AGENT_SESSION_DIR;
    listAllMock.mockReset();
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = saved;
  });

  it("regression: flat dir unset calls plain listAll() once and returns it verbatim", async () => {
    const plain = [makeInfo("a", "2026-01-01T00:00:00Z")];
    listAllMock.mockResolvedValueOnce(plain);
    const result = await listAllSessionsUnion();
    expect(listAllMock).toHaveBeenCalledTimes(1);
    expect(listAllMock).toHaveBeenCalledWith();
    expect(result).toBe(plain);
  });

  it("flat dir set: calls listAll(flatDir) AND listAll(), then merges", async () => {
    const flatDir = join(homedir(), "flatstore");
    process.env.PI_CODING_AGENT_SESSION_DIR = flatDir;
    const fromFlat = [makeInfo("flat-only", "2026-07-01T00:00:00Z")];
    const fromDefault = [makeInfo("default-only", "2026-01-01T00:00:00Z")];
    listAllMock.mockImplementation(async (sessionDir?: string) =>
      sessionDir === flatDir ? fromFlat : fromDefault,
    );
    const result = await listAllSessionsUnion();
    expect(listAllMock).toHaveBeenCalledWith(flatDir);
    expect(listAllMock).toHaveBeenCalledWith();
    expect(result.map((s) => s.id)).toEqual(["flat-only", "default-only"]);
  });

  it("settings dir set, env unset: calls listAll(settingsDir) AND listAll(), then merges", async () => {
    const settingsDir = join(homedir(), "from-settings");
    const fromSettings = [makeInfo("settings-only", "2026-07-01T00:00:00Z")];
    const fromDefault = [makeInfo("default-only", "2026-01-01T00:00:00Z")];
    listAllMock.mockImplementation(async (sessionDir?: string) =>
      sessionDir === settingsDir ? fromSettings : fromDefault,
    );
    const result = await listAllSessionsUnion(settingsDir);
    expect(listAllMock).toHaveBeenCalledTimes(2);
    expect(listAllMock).toHaveBeenCalledWith(settingsDir);
    expect(listAllMock).toHaveBeenCalledWith();
    expect(result.map((s) => s.id)).toEqual(["settings-only", "default-only"]);
  });

  it("the same session id in all three dirs resolves to the env copy, then settings, then default", async () => {
    const flatDir = join(homedir(), "from-env");
    const settingsDir = join(homedir(), "from-settings");
    process.env.PI_CODING_AGENT_SESSION_DIR = flatDir;
    const bySource = new Map<string | undefined, string>([
      [flatDir, "env-copy"],
      [settingsDir, "settings-copy"],
      [undefined, "default-copy"],
    ]);
    listAllMock.mockImplementation(async (sessionDir?: string) => [
      makeInfo("same-id", "2026-03-01T00:00:00Z", bySource.get(sessionDir)),
    ]);
    const all = await listAllSessionsUnion(settingsDir);
    expect(all.map((s) => s.cwd)).toEqual(["env-copy"]);

    delete process.env.PI_CODING_AGENT_SESSION_DIR;
    const noEnv = await listAllSessionsUnion(settingsDir);
    expect(noEnv.map((s) => s.cwd)).toEqual(["settings-copy"]);
  });
});
