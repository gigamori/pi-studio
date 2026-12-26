import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { SettingsPanelController, type SettingsPanelHost } from "./controller.ts";
import { SETTINGS_ROWS } from "./rows.ts";

const NOTICE_KEYS = [
  "notices.cacheMisses",
  "notices.cacheWarming",
  "notices.compactionCosts",
  "notices.reasoningDrops",
] as const;

let root: string;
let agentDir: string;
let cwd: string;

const settingsFile = () => path.join(agentDir, "settings.json");
const readSettings = (): Record<string, any> =>
  JSON.parse(fs.readFileSync(settingsFile(), "utf-8"));

function setUp(extra: Partial<SettingsPanelHost> = {}, initial?: Record<string, unknown>) {
  if (initial) fs.writeFileSync(settingsFile(), JSON.stringify(initial), "utf-8");
  const sm = SettingsManager.create(cwd, agentDir);
  const host: SettingsPanelHost = {
    writeTarget: () => sm,
    liveSessions: () => [],
    agentDir: () => agentDir,
    ...extra,
  };
  return { sm, controller: new SettingsPanelController(host) };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "notices-rows-"));
  agentDir = path.join(root, "agent");
  cwd = path.join(root, "work");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("notices rows", () => {
  it("are four boolean setter rows of the Notices section that apply to open sessions", () => {
    const rows = SETTINGS_ROWS.filter((row) => row.section === "Notices");
    expect(rows.map((row) => [row.key, row.kind, row.write, row.reflect])).toEqual(
      NOTICE_KEYS.map((key) => [key, "boolean", "setter", "session-setter"]),
    );
  });

  it("show off by default and show a value pi's settings.json already holds", async () => {
    const { controller } = setUp({}, { notices: { compactionCosts: true } });
    const rows = (await controller.snapshot())!.rows.filter((row) => row.section === "Notices");
    expect(rows.map((row) => [row.key, row.value, row.origin])).toEqual([
      ["notices.cacheMisses", false, "default"],
      ["notices.cacheWarming", false, "default"],
      ["notices.compactionCosts", true, "global"],
      ["notices.reasoningDrops", false, "default"],
    ]);
  });

  it("write only that key under notices in the global file and keep the others", async () => {
    const { controller, sm } = setUp({}, { theme: "dark", notices: { cacheWarming: true } });

    const outcome = await controller.write("notices.cacheMisses", { kind: "value", value: true });

    expect(outcome).toMatchObject({
      ok: true,
      key: "notices.cacheMisses",
      reflect: "session-setter",
    });
    expect(readSettings()).toEqual({
      theme: "dark",
      notices: { cacheWarming: true, cacheMisses: true },
    });
    expect(sm.getNotices()).toEqual({
      cacheMisses: true,
      cacheWarming: true,
      compactionCosts: false,
      reasoningDrops: false,
    });
  });

  it("turn a notice off again after it was turned on", async () => {
    const { controller, sm } = setUp();
    await controller.write("notices.reasoningDrops", { kind: "value", value: true });
    expect(sm.getNotices().reasoningDrops).toBe(true);

    await controller.write("notices.reasoningDrops", { kind: "value", value: false });

    expect(sm.getNotices().reasoningDrops).toBe(false);
    expect(readSettings().notices.reasoningDrops).toBe(false);
  });

  it("refuse a value that is not a boolean without writing", async () => {
    const { controller } = setUp();
    const outcome = await controller.write("notices.cacheMisses", { kind: "value", value: "yes" });
    expect(outcome).toMatchObject({ ok: false, reason: "invalid" });
    expect(fs.existsSync(settingsFile())).toBe(false);
  });
});

describe("afterSettingsWrite", () => {
  it("runs once with the row key after the write reached the file", async () => {
    const seen: unknown[] = [];
    const afterSettingsWrite = vi.fn((key: string) => {
      seen.push([key, readSettings().notices]);
    });
    const { controller } = setUp({ afterSettingsWrite });

    await controller.write("notices.cacheMisses", { kind: "value", value: true });

    expect(afterSettingsWrite).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([["notices.cacheMisses", { cacheMisses: true }]]);
  });

  it("runs for a setter row outside the notices keys too, carrying its key", async () => {
    const afterSettingsWrite = vi.fn();
    const { controller } = setUp({ afterSettingsWrite });

    await controller.write("retry.maxRetries", { kind: "value", value: 4 });

    expect(afterSettingsWrite).toHaveBeenCalledWith("retry.maxRetries");
  });

  it("does not run when the write was refused", async () => {
    const afterSettingsWrite = vi.fn();
    const { controller } = setUp({ afterSettingsWrite });

    await controller.write("notices.cacheMisses", { kind: "value", value: "yes" });
    await new SettingsPanelController({
      writeTarget: () => undefined,
      liveSessions: () => [],
      agentDir: () => agentDir,
      afterSettingsWrite,
    }).write("notices.cacheMisses", { kind: "value", value: true });

    expect(afterSettingsWrite).not.toHaveBeenCalled();
  });

  it("turns a failing hook into a warning on a write that succeeded", async () => {
    const { controller, sm } = setUp({
      afterSettingsWrite: () => {
        throw new Error("repaint failed");
      },
    });

    const outcome = await controller.write("notices.cacheMisses", { kind: "value", value: true });

    expect(outcome).toMatchObject({ ok: true });
    expect(outcome.ok && outcome.warnings).toEqual([
      "Saved, but applying it failed: repaint failed",
    ]);
    expect(sm.getNotices().cacheMisses).toBe(true);
  });

  it("is optional: a host without it writes as before", async () => {
    const { controller } = setUp();
    expect(
      await controller.write("notices.cacheMisses", { kind: "value", value: true }),
    ).toMatchObject({ ok: true, warnings: [] });
  });
});
