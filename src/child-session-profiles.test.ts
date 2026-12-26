import { beforeEach, describe, expect, it, vi } from "vitest";
import "./vscode-platform.ts";

const settings: Record<string, unknown> = {};
const shownErrors: string[] = [];
let skillForkOptionsSeen: Array<Record<string, unknown>> = [];

vi.mock("vscode", () => ({
  window: {
    showErrorMessage: (msg: string) => {
      shownErrors.push(msg);
    },
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({
      get: (key: string) => settings[key],
    }),
    workspaceFolders: [],
  },
  Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({ fsPath: "" }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));

const {
  readChildSessionExecutionProfiles,
  readChildSessionStopGraceSeconds,
  readChildSessionTimeoutSeconds,
  readExplicitModelChannel,
} = await import("./child-session-profiles.ts");

beforeEach(() => {
  for (const k of Object.keys(settings)) delete settings[k];
  shownErrors.length = 0;
  skillForkOptionsSeen = [];
});

describe("readChildSessionExecutionProfiles", () => {
  it("returns no profiles and no errors when nothing is configured", () => {
    const result = readChildSessionExecutionProfiles();
    expect(result.errors).toEqual([]);
    expect(Object.keys(result.profiles)).toEqual([]);
  });

  it("builds a profile keyed by the level for a fully configured level", () => {
    settings["childSession.model.ultraProvider"] = "anthropic";
    settings["childSession.model.ultraModel"] = "claude-sonnet-5";
    settings["childSession.model.ultraThinking"] = "inherit";

    const result = readChildSessionExecutionProfiles();
    expect(result.errors).toEqual([]);
    expect(Object.keys(result.profiles)).toEqual(["ultra"]);
  });

  it("reports a half-set level with both absolute key names", () => {
    settings["childSession.model.proProvider"] = "anthropic";

    const result = readChildSessionExecutionProfiles();
    expect(result.errors).toEqual([
      "pi.childSession.model.proProvider and pi.childSession.model.proModel must be set together",
    ]);
  });

  it("returns empty profiles when any level errors, not a partial set", () => {
    settings["childSession.model.basicProvider"] = "anthropic";
    settings["childSession.model.basicModel"] = "claude-haiku-4-5";
    settings["childSession.model.proProvider"] = "anthropic";

    const result = readChildSessionExecutionProfiles();
    expect(result.errors.length).toBeGreaterThan(0);
    expect(
      Object.keys(result.profiles),
      "a valid level must not survive an invalid sibling; the profiles are all-or-nothing",
    ).toEqual([]);
  });

  it("performs no UI itself, so a second consumer cannot double-notify", () => {
    settings["childSession.model.proProvider"] = "anthropic";

    readChildSessionExecutionProfiles();
    readChildSessionExecutionProfiles();

    expect(
      shownErrors,
      "this module must stay UI-free; the notification belongs to the single resolver in chat-panel-provider",
    ).toEqual([]);
  });
});

describe("readChildSessionStopGraceSeconds", () => {
  it("uses the core default without warning when unset", () => {
    expect(readChildSessionStopGraceSeconds()).toEqual({ stopGraceSeconds: 30 });
    expect(shownErrors).toEqual([]);
  });

  it("accepts a positive finite fractional number with the section-relative key", () => {
    settings["childSession.stopGraceSeconds"] = 2.5;
    expect(readChildSessionStopGraceSeconds()).toEqual({ stopGraceSeconds: 2.5 });
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, "5", null])(
    "falls back independently and reports invalid value %s",
    (invalid) => {
      settings["childSession.stopGraceSeconds"] = invalid;
      settings["childSession.model.proProvider"] = "anthropic";
      const result = readChildSessionStopGraceSeconds();
      expect(result.stopGraceSeconds).toBe(30);
      expect(result.error).toContain("pi.childSession.stopGraceSeconds");
      expect(readChildSessionExecutionProfiles().errors.length).toBeGreaterThan(0);
      expect(shownErrors).toEqual([]);
    },
  );
});

describe("readChildSessionTimeoutSeconds", () => {
  it("uses the core default of 3300 without warning when unset", () => {
    expect(readChildSessionTimeoutSeconds()).toEqual({ timeoutSeconds: 3300 });
    expect(shownErrors).toEqual([]);
  });

  it.each([1, 600, 2.5, 2147483])("accepts %s with the section-relative key", (value) => {
    settings["childSession.timeoutSeconds"] = value;
    expect(readChildSessionTimeoutSeconds()).toEqual({ timeoutSeconds: value });
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2147484, "600", null])(
    "falls back to 3300 and reports invalid value %s",
    (invalid) => {
      settings["childSession.timeoutSeconds"] = invalid;
      const result = readChildSessionTimeoutSeconds();
      expect(result.timeoutSeconds).toBe(3300);
      expect(result.error).toContain("pi.childSession.timeoutSeconds");
      expect(shownErrors).toEqual([]);
    },
  );

  it("does not change the stop grace, and the stop grace does not change it", () => {
    settings["childSession.stopGraceSeconds"] = 2.5;
    expect(readChildSessionTimeoutSeconds()).toEqual({ timeoutSeconds: 3300 });
    settings["childSession.timeoutSeconds"] = 1200;
    expect(readChildSessionStopGraceSeconds()).toEqual({ stopGraceSeconds: 2.5 });
  });
});

describe("readExplicitModelChannel", () => {
  it("is off with no errors when the setting is unset", () => {
    const result = readExplicitModelChannel();
    expect(result).toEqual({ channel: undefined, errors: [] });
  });

  it("returns the registry shorthand as a channel", () => {
    settings["subagent.explicitModels"] = "registry";
    const result = readExplicitModelChannel();
    expect(result.errors).toEqual([]);
    expect(result.channel).toEqual({ source: "registry" });
  });

  it("returns a validated list channel with its model refs", () => {
    settings["subagent.explicitModels"] = [{ model: "m1", provider: "p1" }, { model: "m2" }];
    const result = readExplicitModelChannel();
    expect(result.errors).toEqual([]);
    expect(result.channel).toEqual({
      source: "list",
      models: [{ model: "m1", provider: "p1" }, { model: "m2" }],
    });
  });

  it("turns the channel off with the parse errors when the value is invalid", () => {
    settings["subagent.explicitModels"] = "everything";
    const result = readExplicitModelChannel();
    expect(result.channel).toBeUndefined();
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("performs no UI itself, so the resolver stays the single notification site", () => {
    settings["subagent.explicitModels"] = "everything";
    readExplicitModelChannel();
    readExplicitModelChannel();
    expect(
      shownErrors,
      "this module must stay UI-free; the notification belongs to the single resolver in chat-panel-provider",
    ).toEqual([]);
  });
});

describe("skill-fork receives the shared profiles", () => {
  it("passes executionProfiles through to the skill-fork factory options", async () => {
    vi.resetModules();
    vi.doMock("@gigamori/pi-skill-fork", () => ({
      createSkillForkExtension: (options: Record<string, unknown>) => {
        skillForkOptionsSeen.push(options);
        return () => ({});
      },
    }));

    settings["skillFork.enabled"] = true;
    await import("./vscode-platform.ts");
    const { buildExtensionRegistrations } = await import("./extensions/index.ts");
    const profiles = {
      ultra: { candidates: [{ provider: "anthropic", model: "m", thinking: "inherit" }] },
    } as never;

    const { registrations } = buildExtensionRegistrations({
      executionProfiles: profiles,
      projectTrusted: true,
    });
    for (const r of registrations) r.buildFactory("main");

    const withProfiles = skillForkOptionsSeen.filter((o) => "executionProfiles" in o);
    expect(
      withProfiles.length,
      "skill-fork must be constructed with the host-resolved profiles, otherwise a frontmatter effort: is inert",
    ).toBeGreaterThan(0);
    expect(withProfiles[0]!.executionProfiles).toBe(profiles);
  });

  it("passes the same host grace to main and subagent-child skill-fork factories", async () => {
    vi.resetModules();
    vi.doMock("@gigamori/pi-skill-fork", () => ({
      createSkillForkExtension: (options: Record<string, unknown>) => {
        skillForkOptionsSeen.push(options);
        return () => ({});
      },
    }));

    settings["skillFork.enabled"] = true;
    await import("./vscode-platform.ts");
    const { buildExtensionRegistrations, getChildExtensionEntries } =
      await import("./extensions/index.ts");
    settings["childSession.stopGraceSeconds"] = 2.5;
    const validated = readChildSessionStopGraceSeconds().stopGraceSeconds;

    const { registrations } = buildExtensionRegistrations({
      stopGraceSeconds: validated,
      projectTrusted: true,
    });
    for (const r of registrations) r.buildFactory("main");
    getChildExtensionEntries({ stopGraceSeconds: validated });
    expect(skillForkOptionsSeen.length).toBeGreaterThanOrEqual(2);
    expect(skillForkOptionsSeen.every((o) => o.stopGraceSeconds === validated)).toBe(true);
  });

  it("passes the same host deadline to main and subagent-child skill-fork factories", async () => {
    vi.resetModules();
    vi.doMock("@gigamori/pi-skill-fork", () => ({
      createSkillForkExtension: (options: Record<string, unknown>) => {
        skillForkOptionsSeen.push(options);
        return () => ({});
      },
    }));

    settings["skillFork.enabled"] = true;
    await import("./vscode-platform.ts");
    const { buildExtensionRegistrations, getChildExtensionEntries } =
      await import("./extensions/index.ts");
    settings["childSession.timeoutSeconds"] = 1200;
    const validated = readChildSessionTimeoutSeconds().timeoutSeconds;

    const { registrations } = buildExtensionRegistrations({
      timeoutSeconds: validated,
      projectTrusted: true,
    });
    for (const r of registrations) r.buildFactory("main");
    getChildExtensionEntries({ timeoutSeconds: validated });
    expect(validated).toBe(1200);
    expect(skillForkOptionsSeen.length).toBeGreaterThanOrEqual(2);
    expect(skillForkOptionsSeen.every((o) => o.timeoutSeconds === validated)).toBe(true);
  });
});
