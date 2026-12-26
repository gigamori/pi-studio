import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { SettingsPanelController, type SettingsPanelHost } from "./controller.ts";
import { SETTINGS_ROWS } from "./rows.ts";

const KEY = "markdown.showLinkUrls";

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
  root = fs.mkdtempSync(path.join(os.tmpdir(), "show-link-urls-row-"));
  agentDir = path.join(root, "agent");
  cwd = path.join(root, "work");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("the Show link URLs row", () => {
  it("is a boolean setter row of the General section that applies to open sessions", () => {
    const row = SETTINGS_ROWS.find((r) => r.key === KEY);
    expect(row).toBeDefined();
    expect([row!.section, row!.label, row!.kind, row!.write, row!.reflect]).toEqual([
      "General",
      "Show link URLs",
      "boolean",
      "setter",
      "session-setter",
    ]);
  });

  it("shows off by default and shows a value pi's settings.json already holds", async () => {
    const off = (await setUp().controller.snapshot())!.rows.find((r) => r.key === KEY);
    expect(off?.value).toBe(false);

    const { controller } = setUp({}, { markdown: { showLinkUrls: true } });
    const on = (await controller.snapshot())!.rows.find((r) => r.key === KEY);
    expect(on?.value).toBe(true);
  });

  it("writes the global settings through pi's setter and then runs afterSettingsWrite once with its key", async () => {
    const seen: unknown[] = [];
    const afterSettingsWrite = vi.fn((key: string) => {
      seen.push([key, readSettings().markdown]);
    });
    const { controller, sm } = setUp({ afterSettingsWrite });

    const outcome = await controller.write(KEY, { kind: "value", value: true });

    expect(outcome).toMatchObject({ ok: true });
    expect(sm.getShowLinkUrls()).toBe(true);
    expect(afterSettingsWrite).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([[KEY, { showLinkUrls: true }]]);
  });
});
