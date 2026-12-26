import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import lockfile from "proper-lockfile";
import { SettingsManager, getAgentDir } from "@earendil-works/pi-coding-agent";
import { SettingsPanelController, type SettingsPanelHost } from "./controller.ts";
import type { SettingsSessionPort } from "./rows.ts";
import {
  SettingsFileWriteError,
  globalSettingsFilePath,
  writeGlobalSettingsKey,
} from "./settings-file-write.ts";

let root: string;
let agentDir: string;
let cwd: string;

function assertUnderRoot(p: string): void {
  const rel = path.relative(root, path.resolve(p));
  expect(rel.startsWith("..") || path.isAbsolute(rel), `refusing to touch ${p}`).toBe(false);
}

function settingsFile(): string {
  return path.join(agentDir, "settings.json");
}

function writeJson(file: string, value: unknown): void {
  assertUnderRoot(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf-8");
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, "utf-8"));
}

function host(
  sm: SettingsManager,
  sessions: SettingsSessionPort[] = [],
  dir = agentDir,
): SettingsPanelHost {
  return {
    writeTarget: () => sm,
    liveSessions: () => sessions,
    agentDir: () => dir,
  };
}

async function smWrittenFile(sm: SettingsManager): Promise<string> {
  sm.setShellCommandPrefix("probe-written-by-settings-manager");
  await sm.flush();
  expect(sm.drainErrors()).toEqual([]);
  const file = settingsFile();
  expect(readJson(file).shellCommandPrefix).toBe("probe-written-by-settings-manager");
  return file;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "settings-file-write-"));
  agentDir = path.join(root, "agent");
  cwd = path.join(root, "work");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("writeGlobalSettingsKey", () => {
  it("changes only the target key and keeps every other key of the file", () => {
    writeJson(settingsFile(), {
      theme: "dark",
      packages: ["npm:a"],
      images: { autoResize: false },
      defaultTools: ["+old"],
    });
    const result = writeGlobalSettingsKey(agentDir, "defaultTools", () => ["+tool_search"]);
    expect(result.written).toBe(true);
    expect(readJson(settingsFile())).toEqual({
      theme: "dark",
      packages: ["npm:a"],
      images: { autoResize: false },
      defaultTools: ["+tool_search"],
    });
  });

  it("retries while another holder has the lock, then fails without touching the file", async () => {
    const sm = SettingsManager.create(cwd, agentDir);
    const file = await smWrittenFile(sm);
    const before = fs.readFileSync(file);
    const release = lockfile.lockSync(file, { realpath: false });
    let error: unknown;
    const started = Date.now();
    try {
      writeGlobalSettingsKey(agentDir, "defaultTools", () => ["+tool_search"]);
    } catch (e) {
      error = e;
    } finally {
      release();
    }
    const elapsed = Date.now() - started;
    expect(error).toBeInstanceOf(SettingsFileWriteError);
    expect((error as SettingsFileWriteError).reason).toBe("locked");
    expect(elapsed, "ten attempts 20 ms apart").toBeGreaterThanOrEqual(150);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    writeGlobalSettingsKey(agentDir, "defaultTools", () => ["+tool_search"]);
    expect(readJson(file).defaultTools).toEqual(["+tool_search"]);
  });

  it("writes one nested key and keeps its siblings", () => {
    writeJson(settingsFile(), { codemode: { inlineBudget: 1234 }, theme: "dark" });
    writeGlobalSettingsKey(agentDir, "codemode.mode", () => "only");
    expect(readJson(settingsFile())).toEqual({
      codemode: { inlineBudget: 1234, mode: "only" },
      theme: "dark",
    });
  });

  it("refuses to write over a global file that is not valid JSON", () => {
    fs.writeFileSync(settingsFile(), '{ "theme": "dark", ', "utf-8");
    const before = fs.readFileSync(settingsFile());
    let error: unknown;
    try {
      writeGlobalSettingsKey(agentDir, "defaultTools", () => ["+tool_search"]);
    } catch (e) {
      error = e;
    }
    expect((error as SettingsFileWriteError).reason).toBe("corrupt");
    expect(fs.readFileSync(settingsFile()).equals(before)).toBe(true);
  });

  it("refuses when a parent segment is not an object", () => {
    writeJson(settingsFile(), { codemode: "on" });
    expect(() => writeGlobalSettingsKey(agentDir, "codemode.mode", () => "only")).toThrow(
      SettingsFileWriteError,
    );
    expect(readJson(settingsFile())).toEqual({ codemode: "on" });
  });

  it("creates the agent dir and file when neither exists, and never writes an empty list", () => {
    const fresh = path.join(root, "fresh-agent");
    writeGlobalSettingsKey(fresh, "defaultTools", () => ["+a"]);
    expect(readJson(path.join(fresh, "settings.json"))).toEqual({ defaultTools: ["+a"] });
    writeGlobalSettingsKey(fresh, "defaultTools", () => []);
    expect(
      readJson(path.join(fresh, "settings.json")),
      "an empty list disables every tool",
    ).toEqual({});
  });
});

describe("defaultTools rows through the controller", () => {
  it("edits the raw global list, keeping +/- entries and not copying project entries", async () => {
    writeJson(settingsFile(), { defaultTools: ["+tool_search"] });
    writeJson(path.join(cwd, ".pi", "settings.json"), { defaultTools: ["+project_tool"] });
    const sm = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    expect(sm.getDefaultTools()).toContain("project_tool");
    const controller = new SettingsPanelController(host(sm));
    const outcome = await controller.write("defaultTools", {
      kind: "tool-list",
      edit: { op: "add", entry: "-bash" },
    });
    expect(outcome.ok).toBe(true);
    expect(readJson(settingsFile()).defaultTools).toEqual(["+tool_search", "-bash"]);
    expect(sm.getGlobalSettings().defaultTools).toEqual(["+tool_search", "-bash"]);
  });

  it("removes the key on reset and when the last entry is removed", async () => {
    writeJson(settingsFile(), { defaultTools: ["+tool_search"], theme: "dark" });
    const sm = SettingsManager.create(cwd, agentDir);
    const controller = new SettingsPanelController(host(sm));
    const removed = await controller.write("defaultTools", {
      kind: "tool-list",
      edit: { op: "remove", entry: "+tool_search" },
    });
    expect(removed.ok).toBe(true);
    expect(readJson(settingsFile())).toEqual({ theme: "dark" });
    expect(sm.getDefaultTools(), "no key means the built-in default tools").toBeUndefined();

    await controller.write("defaultTools", {
      kind: "tool-list",
      edit: { op: "add", entry: "read" },
    });
    expect(sm.getDefaultTools()).toEqual(["read"]);
    const reset = await controller.write("defaultTools", {
      kind: "tool-list",
      edit: { op: "reset" },
    });
    expect(reset.ok).toBe(true);
    expect("defaultTools" in readJson(settingsFile())).toBe(false);
    expect(sm.getDefaultTools()).toBeUndefined();
  });

  it("fails when SettingsManager does not read back what was written", async () => {
    writeJson(settingsFile(), { theme: "dark" });
    const sm = SettingsManager.create(cwd, agentDir);
    const elsewhere = path.join(root, "other-agent");
    fs.mkdirSync(elsewhere);
    const controller = new SettingsPanelController(host(sm, [], elsewhere));
    const outcome = await controller.write("defaultTools", {
      kind: "tool-list",
      edit: { op: "add", entry: "+tool_search" },
    });
    expect(outcome.ok).toBe(false);
    expect(!outcome.ok && outcome.reason).toBe("verify-failed");
    expect(sm.getGlobalSettings().defaultTools).toBeUndefined();
  });

  it("fails without writing when the global file is corrupt", async () => {
    writeJson(settingsFile(), { theme: "dark" });
    const sm = SettingsManager.create(cwd, agentDir);
    const controller = new SettingsPanelController(host(sm));
    const first = await controller.write("defaultTools", {
      kind: "tool-list",
      edit: { op: "add", entry: "+a" },
    });
    expect(first.ok).toBe(true);
    fs.writeFileSync(settingsFile(), "{ not json", "utf-8");
    const corrupt = await controller.write("defaultTools", {
      kind: "tool-list",
      edit: { op: "add", entry: "+tool_search" },
    });
    expect(corrupt.ok).toBe(false);
    expect(fs.readFileSync(settingsFile(), "utf-8")).toBe("{ not json");
  });

  it("reloads every other live SettingsManager after the write", async () => {
    writeJson(settingsFile(), { theme: "dark" });
    const target = SettingsManager.create(cwd, agentDir);
    const other = SettingsManager.create(cwd, agentDir);
    const session = { settingsManager: other } as unknown as SettingsSessionPort;
    const controller = new SettingsPanelController(host(target, [session]));
    await controller.write("defaultTools", {
      kind: "tool-list",
      edit: { op: "add", entry: "+tool_search" },
    });
    expect(other.getGlobalSettings().defaultTools).toEqual(["+tool_search"]);
  });

  it("keeps the directly written key when a setter persists afterwards", async () => {
    writeJson(settingsFile(), { theme: "dark" });
    const sm = SettingsManager.create(cwd, agentDir);
    const controller = new SettingsPanelController(host(sm));
    await controller.write("defaultTools", {
      kind: "tool-list",
      edit: { op: "add", entry: "+tool_search" },
    });
    sm.setTransport("sse");
    await sm.flush();
    expect(readJson(settingsFile())).toEqual({
      theme: "dark",
      defaultTools: ["+tool_search"],
      transport: "sse",
    });
  });
});

describe("defaultTools row: activation in open sessions", () => {
  const addEntry = (entry: string) => ({ kind: "tool-list", edit: { op: "add", entry } }) as const;

  it("calls the host hook after the list is saved, and puts what it returns on the outcome", async () => {
    writeJson(settingsFile(), { theme: "dark" });
    const sm = SettingsManager.create(cwd, agentDir);
    let seenInHook: unknown;
    const applyDefaultTools = vi.fn(async () => {
      seenInHook = readJson(settingsFile()).defaultTools;
      return ["find", "grep"];
    });
    const controller = new SettingsPanelController({ ...host(sm), applyDefaultTools });
    const outcome = await controller.write("defaultTools", addEntry("+find"));
    expect(applyDefaultTools).toHaveBeenCalledTimes(1);
    expect(seenInHook, "the hook runs after the file holds the new list").toEqual(["+find"]);
    expect(outcome.ok && outcome.activated).toEqual(["find", "grep"]);
  });

  it("keeps an empty report on the outcome", async () => {
    writeJson(settingsFile(), { theme: "dark" });
    const sm = SettingsManager.create(cwd, agentDir);
    const controller = new SettingsPanelController({
      ...host(sm),
      applyDefaultTools: async () => [],
    });
    const outcome = await controller.write("defaultTools", addEntry("+find"));
    expect(outcome.ok && outcome.activated).toEqual([]);
  });

  it("leaves activated off when the host has no hook", async () => {
    writeJson(settingsFile(), { theme: "dark" });
    const sm = SettingsManager.create(cwd, agentDir);
    const controller = new SettingsPanelController(host(sm));
    const outcome = await controller.write("defaultTools", addEntry("+find"));
    expect(outcome.ok).toBe(true);
    expect(outcome.ok && "activated" in outcome).toBe(false);
  });

  it("does not call the hook when the write fails", async () => {
    writeJson(settingsFile(), { theme: "dark" });
    const sm = SettingsManager.create(cwd, agentDir);
    const applyDefaultTools = vi.fn(async () => ["find"]);
    const controller = new SettingsPanelController({ ...host(sm), applyDefaultTools });
    const invalid = await controller.write("defaultTools", addEntry(""));
    expect(invalid.ok).toBe(false);
    fs.writeFileSync(settingsFile(), "{ not json", "utf-8");
    const corrupt = await controller.write("defaultTools", addEntry("+find"));
    expect(corrupt.ok).toBe(false);
    expect(applyDefaultTools).not.toHaveBeenCalled();
  });

  it("does not call the hook for another row, even one written the same way", async () => {
    writeJson(settingsFile(), { theme: "dark" });
    const sm = SettingsManager.create(cwd, agentDir);
    const applyDefaultTools = vi.fn(async () => ["find"]);
    const controller = new SettingsPanelController({ ...host(sm), applyDefaultTools });
    const outcome = await controller.write("retry.maxRetries", { kind: "value", value: 4 });
    expect(outcome.ok).toBe(true);
    expect(readJson(settingsFile()).retry).toEqual({ maxRetries: 4 });
    expect(outcome.ok && "activated" in outcome).toBe(false);
    expect(applyDefaultTools).not.toHaveBeenCalled();
  });

  it("still reports the write as saved when the hook throws, and logs a warning", async () => {
    writeJson(settingsFile(), { theme: "dark" });
    const sm = SettingsManager.create(cwd, agentDir);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const controller = new SettingsPanelController({
        ...host(sm),
        applyDefaultTools: async () => {
          throw new Error("session is closing");
        },
      });
      const outcome = await controller.write("defaultTools", addEntry("+find"));
      expect(outcome.ok).toBe(true);
      expect(outcome.ok && "activated" in outcome).toBe(false);
      expect(readJson(settingsFile()).defaultTools).toEqual(["+find"]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("session is closing");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("agent dir from the environment variable", () => {
  const saved = process.env.PI_CODING_AGENT_DIR;
  afterEach(() => {
    if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = saved;
  });

  const forms: Array<[string, (dir: string) => string]> = [
    ["backslash drive path", (dir) => path.win32.normalize(dir)],
    ["forward-slash drive path", (dir) => path.win32.normalize(dir).replace(/\\/g, "/")],
    [
      "MSYS drive path",
      (dir) => {
        const win = path.win32.normalize(dir).replace(/\\/g, "/");
        return `/${win[0]!.toLowerCase()}${win.slice(2)}`;
      },
    ],
  ];

  it.runIf(process.platform === "win32").each(forms)(
    "locks the same file SettingsManager writes (%s)",
    async (_name, toForm) => {
      process.env.PI_CODING_AGENT_DIR = toForm(agentDir);
      const derived = globalSettingsFilePath(getAgentDir());
      assertUnderRoot(derived);
      const sm = SettingsManager.create(cwd);
      const file = await smWrittenFile(sm);
      expect(path.resolve(derived)).toBe(path.resolve(file));
      const release = lockfile.lockSync(file, { realpath: false });
      let error: unknown;
      try {
        writeGlobalSettingsKey(getAgentDir(), "defaultTools", () => ["+tool_search"]);
      } catch (e) {
        error = e;
      } finally {
        release();
      }
      expect((error as SettingsFileWriteError).reason).toBe("locked");
      writeGlobalSettingsKey(getAgentDir(), "defaultTools", () => ["+tool_search"]);
      await sm.reload();
      expect(sm.getGlobalSettings().defaultTools).toEqual(["+tool_search"]);
    },
  );
});
