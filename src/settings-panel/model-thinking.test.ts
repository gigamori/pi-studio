import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { SettingsPanelHost } from "./controller.ts";
import { SettingsPanelController } from "./controller.ts";
import type { SettingsSessionPort } from "./rows.ts";
import {
  type ModelThinkingModelSource,
  type ModelThinkingOrigin,
  type ModelThinkingSession,
  clearModelThinking,
  createModelMapHandler,
  listModelThinking,
  modelThinkingKey,
  setModelThinking,
} from "./model-thinking.ts";

vi.mock("vscode", () => ({
  window: { showErrorMessage: vi.fn(), showInformationMessage: vi.fn() },
  workspace: { getConfiguration: vi.fn(() => ({ get: vi.fn() })) },
}));

function model(provider: string, id: string, extra: Record<string, unknown>): Model<Api> {
  return { provider, id, name: id, contextWindow: 200000, ...extra } as unknown as Model<Api>;
}

const plain = model("local", "plain-model", { reasoning: false });
const thinker = model("anthropic", "thinker", { reasoning: true });
const extended = model("openai", "big", { reasoning: true, thinkingLevelMap: { xhigh: "xhigh" } });
const routed = model("openrouter", "anthropic/claude-3.5-sonnet", { reasoning: true });
const offline = model("google", "offline-model", { reasoning: true });
const available = [plain, thinker, extended, routed];

const source: ModelThinkingModelSource = {
  listModels: async () => available,
  findModel: (provider, id) => available.find((m) => m.provider === provider && m.id === id),
};

let root: string;
let agentDir: string;
let cwd: string;

function settingsFile(): string {
  return path.join(agentDir, "settings.json");
}

function writeJson(file: string, value: unknown): void {
  const rel = path.relative(root, file);
  expect(rel.startsWith("..") || path.isAbsolute(rel), `refusing to touch ${file}`).toBe(false);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf-8");
}

function readJson(file: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(file, "utf-8"));
}

function host(sm: SettingsManager, sessions: SettingsSessionPort[] = []): SettingsPanelHost {
  return { writeTarget: () => sm, liveSessions: () => sessions, agentDir: () => agentDir };
}

function session(sm: SettingsManager, m: Model<Api> | undefined) {
  return {
    settingsManager: sm,
    model: m ? { provider: m.provider, id: m.id } : undefined,
    setThinkingLevel: vi.fn(),
  };
}

function origin(s: ModelThinkingSession | undefined) {
  return {
    session: s,
    saveSettingsForSession: vi.fn(),
    pushState: vi.fn(),
  } satisfies ModelThinkingOrigin;
}

function asPorts(...sessions: ModelThinkingSession[]): SettingsSessionPort[] {
  return sessions as unknown as SettingsSessionPort[];
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "model-thinking-"));
  agentDir = path.join(root, "agent");
  cwd = path.join(root, "work");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  writeJson(settingsFile(), { theme: "dark" });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("model list", () => {
  it("reads available models without touching the picker's remembered rows", async () => {
    const { AuthModelController } = await import("../auth-model-controller.ts");
    const controller = new AuthModelController({
      modelRegistry: {
        getAvailable: () => available,
        find: (p: string, id: string) =>
          [...available, offline].find((m) => m.provider === p && m.id === id),
      },
      settingsManager: { getEnabledModels: () => ["anthropic/*"] },
      ensureSession: async () => {},
    } as any);
    const remembered = [{ id: "gone", provider: "x", unavailable: true }];
    (controller as any).modelPicker.lastKnownModels = remembered;
    const models = await controller.getSettingsModels();
    expect(models.map((m) => m.id)).toEqual(available.map((m) => m.id));
    expect((controller as any).modelPicker.lastKnownModels).toEqual([
      { id: "gone", provider: "x", unavailable: true },
    ]);
    expect(
      controller.findSettingsModel("google", "offline-model"),
      "not available, not editable",
    ).toBeUndefined();
    expect(controller.findSettingsModel("openai", "big")).toBe(extended);
  });

  it("offers each model only the levels it supports", async () => {
    const sm = SettingsManager.create(cwd, agentDir);
    const list = (await listModelThinking(host(sm), source, undefined))!;
    const levels = Object.fromEntries(list.rows.map((r) => [`${r.provider}/${r.id}`, r.levels]));
    expect(levels["local/plain-model"]).toEqual(["off"]);
    expect(levels["anthropic/thinker"]).toEqual(["off", "minimal", "low", "medium", "high"]);
    expect(levels["openai/big"]).toEqual(["off", "minimal", "low", "medium", "high", "xhigh"]);
  });

  it("puts the origin session's model first and groups the rest by provider", async () => {
    writeJson(settingsFile(), { theme: "dark", enabledModels: ["anthropic/*"] });
    const sm = SettingsManager.create(cwd, agentDir);
    expect(sm.getEnabledModels(), "the fixture must carry the filter").toEqual(["anthropic/*"]);
    const list = (await listModelThinking(host(sm), source, origin(session(sm, extended))))!;
    expect(list.rows.map((r) => r.id)).toEqual([
      "big",
      "plain-model",
      "thinker",
      "anthropic/claude-3.5-sonnet",
    ]);
    expect(list.rows[0]!.isCurrent).toBe(true);
  });

  it("reports an unreadable project settings file with its layer and path", async () => {
    writeJson(settingsFile(), { theme: "dark" });
    const projectFile = path.join(cwd, ".pi", "settings.json");
    writeJson(projectFile, { modelThinkingLevels: { "openai/big": "low" } });
    const sm = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    fs.writeFileSync(projectFile, "{ broken", "utf-8");

    const list = (await listModelThinking(host(sm), source, undefined))!;

    expect(list.loadErrors).toHaveLength(1);
    expect(list.loadErrors[0]).toMatchObject({ scope: "project", path: projectFile });
    expect(list.loadErrors[0]!.message).not.toBe("");
  });

  it("reports an unreadable global settings file with its layer and path", async () => {
    writeJson(settingsFile(), { theme: "dark" });
    const sm = SettingsManager.create(cwd, agentDir);
    fs.writeFileSync(settingsFile(), "{ broken", "utf-8");

    const list = (await listModelThinking(host(sm), source, undefined))!;

    expect(list.loadErrors).toHaveLength(1);
    expect(list.loadErrors[0]).toMatchObject({ scope: "global", path: settingsFile() });
  });

  it("counts overrides for models that are not in the list", async () => {
    writeJson(settingsFile(), {
      modelThinkingLevels: { "google/offline-model": "high", "openai/big": "low" },
    });
    const sm = SettingsManager.create(cwd, agentDir);
    const list = (await listModelThinking(host(sm), source, undefined))!;
    expect(list.unlistedOverrideCount).toBe(1);
    expect(list.rows.map((r) => r.id)).not.toContain("offline-model");
  });
});

describe("set and clear", () => {
  it("round-trips a level for a model id containing slash and dot", async () => {
    const sm = SettingsManager.create(cwd, agentDir);
    const outcome = await setModelThinking(
      host(sm),
      source,
      undefined,
      "openrouter",
      "anthropic/claude-3.5-sonnet",
      "high",
    );
    expect(outcome.ok).toBe(true);
    expect(sm.getModelThinkingLevel("openrouter", "anthropic/claude-3.5-sonnet")).toBe("high");
    const list = (await listModelThinking(host(sm), source, undefined))!;
    const row = list.rows.find((r) => r.id === "anthropic/claude-3.5-sonnet")!;
    expect(row.globalLevel).toBe("high");
    expect(row.effectiveLevel).toBe("high");
  });

  it("builds the same map key the upstream setter writes", async () => {
    const sm = SettingsManager.create(cwd, agentDir);
    await setModelThinking(
      host(sm),
      source,
      undefined,
      "openrouter",
      "anthropic/claude-3.5-sonnet",
      "low",
    );
    await setModelThinking(host(sm), source, undefined, "openai", "big", "xhigh");
    const keys = Object.keys(readJson(settingsFile()).modelThinkingLevels).sort();
    expect(keys).toEqual(
      [
        modelThinkingKey("openrouter", "anthropic/claude-3.5-sonnet"),
        modelThinkingKey("openai", "big"),
      ].sort(),
    );
  });

  it("refuses a level the model does not support and leaves the file alone", async () => {
    const sm = SettingsManager.create(cwd, agentDir);
    const before = fs.readFileSync(settingsFile());
    const outcome = await setModelThinking(
      host(sm),
      source,
      undefined,
      "anthropic",
      "thinker",
      "xhigh",
    );
    expect(!outcome.ok && outcome.reason).toBe("unsupported-level");
    const plainOutcome = await setModelThinking(
      host(sm),
      source,
      undefined,
      "local",
      "plain-model",
      "low",
    );
    expect(!plainOutcome.ok && plainOutcome.reason).toBe("unsupported-level");
    expect(fs.readFileSync(settingsFile()).equals(before)).toBe(true);
  });

  it("refuses a model that is not available", async () => {
    const sm = SettingsManager.create(cwd, agentDir);
    const outcome = await setModelThinking(
      host(sm),
      source,
      undefined,
      "google",
      "offline-model",
      "high",
    );
    expect(!outcome.ok && outcome.reason).toBe("unavailable");
  });

  it("clears one model and keeps the others, dropping the map with the last one", async () => {
    const sm = SettingsManager.create(cwd, agentDir);
    await setModelThinking(host(sm), source, undefined, "openai", "big", "high");
    await setModelThinking(host(sm), source, undefined, "anthropic", "thinker", "low");
    expect((await clearModelThinking(host(sm), source, undefined, "openai", "big")).ok).toBe(true);
    expect(readJson(settingsFile()).modelThinkingLevels).toEqual({ "anthropic/thinker": "low" });
    await clearModelThinking(host(sm), source, undefined, "anthropic", "thinker");
    expect(readJson(settingsFile())).toEqual({ theme: "dark" });
  });

  it("keeps a level another writer added after the panel loaded", async () => {
    const sm = SettingsManager.create(cwd, agentDir);
    writeJson(settingsFile(), {
      theme: "dark",
      modelThinkingLevels: { "google/offline-model": "high" },
    });
    await setModelThinking(host(sm), source, undefined, "openai", "big", "low");
    expect(readJson(settingsFile()).modelThinkingLevels).toEqual({
      "google/offline-model": "high",
      "openai/big": "low",
    });
  });

  it("updates every other SettingsManager a live session holds", async () => {
    const target = SettingsManager.create(cwd, agentDir);
    const older = SettingsManager.create(cwd, agentDir);
    const sessions = asPorts(session(target, undefined), session(older, undefined));
    await setModelThinking(host(target, sessions), source, undefined, "openai", "big", "high");
    expect(older.getModelThinkingLevel("openai", "big")).toBe("high");
  });

  it("goes through the controller's model-map handler", async () => {
    const sm = SettingsManager.create(cwd, agentDir);
    const controller = new SettingsPanelController(host(sm));
    controller.registerKindHandler("model-map", createModelMapHandler(source));
    const outcome = await controller.write("modelThinkingLevels", {
      kind: "model-map",
      verb: "set",
      provider: "openai",
      modelId: "big",
      level: "medium",
    });
    expect(outcome.ok).toBe(true);
    expect(sm.getModelThinkingLevel("openai", "big")).toBe("medium");
  });
});

describe("project layer", () => {
  it("shows the trusted project value as effective and keeps it after a global clear", async () => {
    writeJson(path.join(cwd, ".pi", "settings.json"), {
      modelThinkingLevels: { "openai/big": "low" },
    });
    const sm = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    await setModelThinking(host(sm), source, undefined, "openai", "big", "high");
    let row = (await listModelThinking(host(sm), source, undefined))!.rows.find(
      (r) => r.id === "big",
    )!;
    expect(row.globalLevel).toBe("high");
    expect(row.projectLevel).toBe("low");
    expect(row.effectiveLevel).toBe("low");
    await clearModelThinking(host(sm), source, undefined, "openai", "big");
    row = (await listModelThinking(host(sm), source, undefined))!.rows.find((r) => r.id === "big")!;
    expect(row.globalLevel).toBeUndefined();
    expect(row.effectiveLevel).toBe("low");
  });

  it("ignores the project layer of an untrusted workspace", async () => {
    writeJson(path.join(cwd, ".pi", "settings.json"), {
      modelThinkingLevels: { "openai/big": "low" },
    });
    const sm = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
    const list = (await listModelThinking(host(sm), source, undefined))!;
    expect(list.projectTrusted).toBe(false);
    const row = list.rows.find((r) => r.id === "big")!;
    expect(row.projectLevel).toBeUndefined();
    expect(row.effectiveLevel).toBeUndefined();
  });
});

describe("the requesting session", () => {
  it("gets the effective level, its tab is saved and its state pushed; other sessions are untouched", async () => {
    writeJson(path.join(cwd, ".pi", "settings.json"), {
      modelThinkingLevels: { "openai/big": "low" },
    });
    const sm = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const mine = session(sm, extended);
    const sameModelElsewhere = session(sm, extended);
    const port = origin(mine);
    await setModelThinking(
      host(sm, asPorts(mine, sameModelElsewhere)),
      source,
      port,
      "openai",
      "big",
      "high",
    );
    expect(mine.setThinkingLevel).toHaveBeenCalledTimes(1);
    expect(
      mine.setThinkingLevel.mock.calls[0],
      "the project value wins; nothing is persisted as a default",
    ).toEqual(["low"]);
    expect(port.saveSettingsForSession).toHaveBeenCalledWith(mine);
    expect(port.pushState).toHaveBeenCalledWith(mine);
    expect(sameModelElsewhere.setThinkingLevel).not.toHaveBeenCalled();
  });

  it("is left alone when it runs a different model", async () => {
    const sm = SettingsManager.create(cwd, agentDir);
    const mine = session(sm, thinker);
    const port = origin(mine);
    const outcome = await setModelThinking(host(sm), source, port, "openai", "big", "high");
    expect(outcome.ok).toBe(true);
    expect(sm.getModelThinkingLevel("openai", "big")).toBe("high");
    expect(mine.setThinkingLevel).not.toHaveBeenCalled();
    expect(port.saveSettingsForSession).not.toHaveBeenCalled();
  });

  it("keeps its level after a clear when no default level is set, and takes the default when one is", async () => {
    const sm = SettingsManager.create(cwd, agentDir);
    const mine = session(sm, extended);
    await setModelThinking(host(sm), source, undefined, "openai", "big", "high");
    await clearModelThinking(host(sm), source, origin(mine), "openai", "big");
    expect(mine.setThinkingLevel, "no built-in fallback level is applied").not.toHaveBeenCalled();
    writeJson(settingsFile(), {
      defaultThinkingLevel: "minimal",
      modelThinkingLevels: { "openai/big": "high" },
    });
    await clearModelThinking(host(sm), source, origin(mine), "openai", "big");
    expect(mine.setThinkingLevel).toHaveBeenCalledWith("minimal");
  });

  it("is not changed when the write fails on a corrupt global file", async () => {
    const sm = SettingsManager.create(cwd, agentDir);
    const mine = session(sm, extended);
    const port = origin(mine);
    expect((await setModelThinking(host(sm), source, port, "openai", "big", "low")).ok).toBe(true);
    expect(mine.setThinkingLevel.mock.calls).toEqual([["low"]]);
    fs.writeFileSync(settingsFile(), "{ broken", "utf-8");
    const outcome = await setModelThinking(host(sm), source, port, "openai", "big", "high");
    expect(outcome.ok).toBe(false);
    expect(mine.setThinkingLevel.mock.calls).toEqual([["low"]]);
    expect(fs.readFileSync(settingsFile(), "utf-8")).toBe("{ broken");
  });

  it("keeps the live level of a model unchanged when the write fails on a corrupt global file", async () => {
    const sm = SettingsManager.create(cwd, agentDir);
    expect((await setModelThinking(host(sm), source, undefined, "openai", "big", "low")).ok).toBe(
      true,
    );
    fs.writeFileSync(settingsFile(), "{ broken", "utf-8");
    const failedSet = await setModelThinking(host(sm), source, undefined, "openai", "big", "high");
    expect(failedSet.ok).toBe(false);
    expect(sm.getModelThinkingLevel("openai", "big")).toBe("low");
    const failedSetOther = await setModelThinking(
      host(sm),
      source,
      undefined,
      "anthropic",
      "thinker",
      "high",
    );
    expect(failedSetOther.ok).toBe(false);
    expect(sm.getModelThinkingLevel("anthropic", "thinker")).toBeUndefined();
    const failedClear = await clearModelThinking(host(sm), source, undefined, "openai", "big");
    expect(failedClear.ok).toBe(false);
    expect(sm.getModelThinkingLevel("openai", "big")).toBe("low");
  });
});
