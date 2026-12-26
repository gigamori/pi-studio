import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { Usage } from "@earendil-works/pi-ai";
import {
  listAllSessionsUnion,
  listSessionsUnion,
  resolveConfiguredSessionDir,
} from "./session-list.ts";

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function writeRealSession(
  id: string,
  cwd: string,
  sessionDir?: string,
  fixedId?: string,
): { id: string; dir: string } {
  const sm = sessionDir ? SessionManager.create(cwd, sessionDir) : SessionManager.create(cwd);
  sm.newSession(fixedId ? { id: fixedId } : undefined);
  sm.appendMessage({
    role: "user",
    content: [{ type: "text", text: `prompt ${id}` }],
    timestamp: Date.now(),
  });
  sm.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: `reply ${id}` }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "test-model",
    usage: ZERO_USAGE,
    stopReason: "stop",
    timestamp: Date.now(),
  });
  return { id: sm.getSessionId(), dir: sm.getSessionDir() };
}

describe("session-list integration (real SessionManager)", () => {
  let savedAgentDir: string | undefined;
  let savedSessionDir: string | undefined;
  let agentDir: string;
  let flatDir: string;

  beforeEach(() => {
    savedAgentDir = process.env.PI_CODING_AGENT_DIR;
    savedSessionDir = process.env.PI_CODING_AGENT_SESSION_DIR;
    delete process.env.PI_CODING_AGENT_SESSION_DIR;
    agentDir = mkdtempSync(join(tmpdir(), "pi-studio-sl-agentdir-"));
    flatDir = mkdtempSync(join(tmpdir(), "pi-studio-sl-flat-"));
    process.env.PI_CODING_AGENT_DIR = agentDir;
  });

  afterEach(() => {
    if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
    if (savedSessionDir === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = savedSessionDir;
    rmSync(agentDir, { recursive: true, force: true });
    rmSync(flatDir, { recursive: true, force: true });
  });

  it("list(): the flat store's cwd filter excludes a different-cwd session", async () => {
    const cwd = join(tmpdir(), "pi-studio-sl-fixture-cwd-a");
    const otherCwd = join(tmpdir(), "pi-studio-sl-fixture-cwd-b");
    process.env.PI_CODING_AGENT_SESSION_DIR = flatDir;

    const flatMatch = writeRealSession("flat-match", cwd, flatDir);
    writeRealSession("flat-other-cwd", otherCwd, flatDir);
    const defaultMatch = writeRealSession("default-match", cwd);

    const result = await listSessionsUnion(cwd);
    expect(result.map((s) => s.id).sort()).toEqual([flatMatch.id, defaultMatch.id].sort());
  });

  it("listAllSessionsUnion(): unlike list(), a different-cwd flat session IS included (no cwd filter)", async () => {
    const cwd = join(tmpdir(), "pi-studio-sl-fixture-cwd-c");
    const otherCwd = join(tmpdir(), "pi-studio-sl-fixture-cwd-d");
    process.env.PI_CODING_AGENT_SESSION_DIR = flatDir;

    const flatMatch = writeRealSession("flat-match-2", cwd, flatDir);
    const flatOther = writeRealSession("flat-other-cwd-2", otherCwd, flatDir);
    const defaultMatch = writeRealSession("default-match-2", cwd);

    const result = await listAllSessionsUnion();
    expect(result.map((s) => s.id).sort()).toEqual(
      [flatMatch.id, flatOther.id, defaultMatch.id].sort(),
    );
  });

  it("D5 degenerate case: flat dir === default per-cwd session dir yields no duplicates", async () => {
    const cwd = join(tmpdir(), "pi-studio-sl-fixture-cwd-e");
    const solo = writeRealSession("solo", cwd);
    process.env.PI_CODING_AGENT_SESSION_DIR = solo.dir;

    const result = await listSessionsUnion(cwd);
    expect(result.map((s) => s.id)).toEqual([solo.id]);
  });

  it("list(): a settings-dir session shows for its own cwd only", async () => {
    const cwd = join(tmpdir(), "pi-studio-sl-fixture-cwd-g");
    const otherCwd = join(tmpdir(), "pi-studio-sl-fixture-cwd-h");

    const settingsMatch = writeRealSession("settings-match", cwd, flatDir);
    writeRealSession("settings-other-cwd", otherCwd, flatDir);
    const defaultMatch = writeRealSession("default-match-3", cwd);

    const result = await listSessionsUnion(cwd, flatDir);
    expect(result.map((s) => s.id).sort()).toEqual([settingsMatch.id, defaultMatch.id].sort());
  });

  it("listAllSessionsUnion(): the settings dir widens all-scope to every cwd in it", async () => {
    const cwd = join(tmpdir(), "pi-studio-sl-fixture-cwd-i");
    const otherCwd = join(tmpdir(), "pi-studio-sl-fixture-cwd-j");

    const settingsMatch = writeRealSession("settings-match-2", cwd, flatDir);
    const settingsOther = writeRealSession("settings-other-cwd-2", otherCwd, flatDir);
    const defaultMatch = writeRealSession("default-match-4", cwd);

    const result = await listAllSessionsUnion(flatDir);
    expect(result.map((s) => s.id).sort()).toEqual(
      [settingsMatch.id, settingsOther.id, defaultMatch.id].sort(),
    );
  });

  it("settings dir equal to the default per-cwd dir yields no duplicates", async () => {
    const cwd = join(tmpdir(), "pi-studio-sl-fixture-cwd-k");
    const solo = writeRealSession("solo-2", cwd);

    const result = await listSessionsUnion(cwd, solo.dir);
    expect(result.map((s) => s.id)).toEqual([solo.id]);
  });

  it("a settings dir that does not exist adds nothing and does not fail the list", async () => {
    const cwd = join(tmpdir(), "pi-studio-sl-fixture-cwd-l");
    const defaultMatch = writeRealSession("default-match-5", cwd);

    const result = await listSessionsUnion(cwd, join(flatDir, "missing"));
    expect(result.map((s) => s.id)).toEqual([defaultMatch.id]);
  });

  it("the env dir wins over the settings dir when both hold the same session id", async () => {
    const cwd = join(tmpdir(), "pi-studio-sl-fixture-cwd-m");
    const settingsDir = mkdtempSync(join(tmpdir(), "pi-studio-sl-settings-"));
    try {
      process.env.PI_CODING_AGENT_SESSION_DIR = flatDir;
      const inEnv = writeRealSession("same-id", cwd, flatDir);
      writeRealSession("same-id-settings-copy", cwd, settingsDir, inEnv.id);
      const settingsOnly = await SessionManager.list(cwd, settingsDir);
      expect(
        settingsOnly.map((s) => s.id),
        "non-vacuity guard: the settings dir has to hold its own copy of the id before the winner means anything",
      ).toEqual([inEnv.id]);

      const result = await listSessionsUnion(cwd, settingsDir);
      expect(result.map((s) => s.id)).toEqual([inEnv.id]);
      expect(result[0]!.path.startsWith(flatDir)).toBe(true);
    } finally {
      rmSync(settingsDir, { recursive: true, force: true });
    }
  });

  it("regression: flat dir unset — listSessionsUnion/listAllSessionsUnion match plain list()/listAll()", async () => {
    const cwd = join(tmpdir(), "pi-studio-sl-fixture-cwd-f");
    const plainOnly = writeRealSession("plain-only", cwd);
    delete process.env.PI_CODING_AGENT_SESSION_DIR;

    const [plainList, unionList] = await Promise.all([
      SessionManager.list(cwd),
      listSessionsUnion(cwd),
    ]);
    expect(
      unionList.map((s) => s.id),
      "non-vacuity guard: the equality below also holds for two empty lists, so the fixture has to be shown present first",
    ).toEqual([plainOnly.id]);
    expect(unionList.map((s) => s.id)).toEqual(plainList.map((s) => s.id));

    const [plainAll, unionAll] = await Promise.all([
      SessionManager.listAll(),
      listAllSessionsUnion(),
    ]);
    expect(unionAll.map((s) => s.id)).toContain(plainOnly.id);
    expect(unionAll.map((s) => s.id).sort()).toEqual(plainAll.map((s) => s.id).sort());
  });

  describe("settings sessionDir through a real settings manager", () => {
    let projectDir: string;
    let sessionsDir: string;

    beforeEach(() => {
      projectDir = mkdtempSync(join(tmpdir(), "pi-studio-sl-project-"));
      sessionsDir = join(projectDir, "cli-sessions");
      mkdirSync(join(projectDir, ".pi"), { recursive: true });
    });

    afterEach(() => {
      rmSync(projectDir, { recursive: true, force: true });
    });

    it("a project-scope value is ignored while the project is untrusted and used once trusted", () => {
      writeFileSync(
        join(projectDir, ".pi", "settings.json"),
        JSON.stringify({ sessionDir: sessionsDir }),
      );
      const untrusted = SettingsManager.create(projectDir, agentDir, { projectTrusted: false });
      const trusted = SettingsManager.create(projectDir, agentDir, { projectTrusted: true });
      expect(resolveConfiguredSessionDir(untrusted, projectDir)).toBeUndefined();
      expect(resolveConfiguredSessionDir(trusted, projectDir)).toBe(resolve(sessionsDir));
    });

    it("a global-scope value is used whatever the project trust is", () => {
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ sessionDir: sessionsDir }));
      const untrusted = SettingsManager.create(projectDir, agentDir, { projectTrusted: false });
      expect(resolveConfiguredSessionDir(untrusted, projectDir)).toBe(resolve(sessionsDir));
    });

    it("a relative value resolves against the workspace cwd", () => {
      writeFileSync(
        join(projectDir, ".pi", "settings.json"),
        JSON.stringify({ sessionDir: "cli-sessions" }),
      );
      const trusted = SettingsManager.create(projectDir, agentDir, { projectTrusted: true });
      expect(resolveConfiguredSessionDir(trusted, projectDir)).toBe(resolve(sessionsDir));
    });

    it("sessions the CLI wrote to the configured dir are listed for the workspace", async () => {
      writeFileSync(
        join(projectDir, ".pi", "settings.json"),
        JSON.stringify({ sessionDir: sessionsDir }),
      );
      const written = writeRealSession("cli-written", projectDir, sessionsDir);
      const trusted = SettingsManager.create(projectDir, agentDir, { projectTrusted: true });
      const untrusted = SettingsManager.create(projectDir, agentDir, { projectTrusted: false });

      const seen = await listSessionsUnion(
        projectDir,
        resolveConfiguredSessionDir(trusted, projectDir),
      );
      const hidden = await listSessionsUnion(
        projectDir,
        resolveConfiguredSessionDir(untrusted, projectDir),
      );
      expect(seen.map((s) => s.id)).toEqual([written.id]);
      expect(hidden.map((s) => s.id)).toEqual([]);
    });
  });
});
