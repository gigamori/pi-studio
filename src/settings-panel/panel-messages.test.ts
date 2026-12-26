import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { PostTarget } from "../chat-host.ts";
import type { SettingsWriteOutcomeInfo, ViewBoundMsg } from "../webview/protocol.ts";
import {
  SettingsPanelController,
  type SettingsPanelHost,
  type SettingsSurface,
} from "./controller.ts";
import { createModelMapHandler, type ModelThinkingModelSource } from "./model-thinking.ts";
import {
  parseSettingsWriteRequest,
  SettingsPanelMessages,
  type SettingsPanelMessagesHost,
} from "./panel-messages.ts";
import { CURRENT_SETTINGS_STAGE, SETTINGS_ROWS, type SettingsSessionPort } from "./rows.ts";
import { buildVscodeRows } from "./vscode-rows.ts";

const manifestRows = buildVscodeRows(
  JSON.parse(
    fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"),
      "utf-8",
    ),
  ),
);

function model(provider: string, id: string, extra: Record<string, unknown>): Model<Api> {
  return { provider, id, name: id, contextWindow: 200000, ...extra } as unknown as Model<Api>;
}

const plain = model("local", "plain-model", { reasoning: false });
const thinker = model("anthropic", "thinker", { reasoning: true });
const available = [plain, thinker];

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

function writeText(file: string, text: string): void {
  const rel = path.relative(root, file);
  expect(rel.startsWith("..") || path.isAbsolute(rel), `refusing to touch ${file}`).toBe(false);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf-8");
}

function writeJson(file: string, value: unknown): void {
  writeText(file, JSON.stringify(value, null, 2));
}

function readJson(file: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(file, "utf-8"));
}

interface Rig {
  sm: SettingsManager;
  posts: { target: PostTarget; event: ViewBoundMsg }[];
  events: ViewBoundMsg[];
  messages: SettingsPanelMessages;
  session: {
    settingsManager: SettingsManager;
    model: { provider: string; id: string };
    setThinkingLevel: ReturnType<typeof vi.fn>;
    agent: { transport: string };
    setCacheWarmingMode: ReturnType<typeof vi.fn>;
  };
  port: {
    saveSettingsForSession: ReturnType<typeof vi.fn>;
    pushState: ReturnType<typeof vi.fn>;
  };
  host: SettingsPanelMessagesHost & {
    ensureSession: ReturnType<typeof vi.fn<() => Promise<void>>>;
    openVscodeSetting: ReturnType<typeof vi.fn>;
    surfaceKind: ReturnType<typeof vi.fn<(origin: string) => SettingsSurface>>;
  };
  controller: SettingsPanelController;
  vscodeUpdate: ReturnType<typeof vi.fn<(key: string, value: unknown) => Promise<void>>>;
}

interface RigOptions {
  vscodeRows?: ReturnType<typeof buildVscodeRows>;
  surfaces?: Record<string, SettingsSurface>;
  vscodeStore?: Record<string, unknown>;
  remoteWindow?: boolean;
}

function rig(
  sm: SettingsManager,
  otherInstances: SettingsManager[] = [],
  options: RigOptions = {},
): Rig {
  const posts: Rig["posts"] = [];
  const vscodeUpdate = vi.fn<(key: string, value: unknown) => Promise<void>>(async (key, value) => {
    if (options.vscodeStore) options.vscodeStore[key] = value;
  });
  const session = {
    settingsManager: sm,
    model: { provider: "anthropic", id: "thinker" },
    setThinkingLevel: vi.fn(),
    agent: { transport: "auto" },
    setCacheWarmingMode: vi.fn(),
  };
  const port = { saveSettingsForSession: vi.fn(), pushState: vi.fn() };
  const panelHost: SettingsPanelHost = {
    writeTarget: () => sm,
    liveSessions: () => [
      session as unknown as SettingsSessionPort,
      ...otherInstances.map(
        (settingsManager) =>
          ({
            settingsManager,
            agent: { transport: "auto" },
            setCacheWarmingMode: vi.fn(),
          }) as unknown as SettingsSessionPort,
      ),
    ],
    agentDir: () => agentDir,
    vscodeUpdate,
    ...(options.vscodeStore ? { vscodeSetting: (key) => options.vscodeStore![key] } : {}),
    ...(options.remoteWindow === undefined
      ? {}
      : { vscodeRemoteWindow: () => options.remoteWindow! }),
  };
  const controller = new SettingsPanelController(
    panelHost,
    SETTINGS_ROWS,
    CURRENT_SETTINGS_STAGE,
    options.vscodeRows ?? [],
  );
  controller.registerKindHandler("model-map", createModelMapHandler(source));
  const host = {
    postEvent: (target: PostTarget, event: ViewBoundMsg) => posts.push({ target, event }),
    ensureSession: vi.fn(async () => {}),
    originPort: () => ({ session, ...port }),
    openVscodeSetting: vi.fn(),
    notify: vi.fn(),
    surfaceKind: vi.fn((origin: string): SettingsSurface => options.surfaces?.[origin] ?? "vscode"),
  };
  const messages = new SettingsPanelMessages(controller, source, host);
  return {
    sm,
    posts,
    get events() {
      return posts.map((p) => p.event);
    },
    messages,
    session,
    port,
    host,
    controller,
    vscodeUpdate,
  };
}

function kinds(r: Rig): string[] {
  return r.events.map((e) => e.kind);
}

function find<K extends ViewBoundMsg["kind"]>(r: Rig, kind: K) {
  return r.events.filter((e) => e.kind === kind) as Extract<ViewBoundMsg, { kind: K }>[];
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "settings-panel-msg-"));
  agentDir = path.join(root, "agent");
  cwd = path.join(root, "work");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  writeJson(settingsFile(), { theme: "dark" });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("open", () => {
  it("answers the asking surface with the rows, then the model list", async () => {
    const r = rig(SettingsManager.create(cwd, agentDir));
    await r.messages.open("surface-7");
    expect(kinds(r)).toEqual(["settings_state", "model_thinking_state"]);
    const state = find(r, "settings_state")[0]!;
    expect(state.open).toBe(true);
    expect(state.snapshot!.rows.some((row) => row.key === "transport")).toBe(true);
    const list = find(r, "model_thinking_state")[0]!.list!;
    expect(list.rows.map((row) => row.id).sort()).toEqual(["plain-model", "thinker"]);
    expect(r.posts.every((p) => p.target.to === "surface")).toBe(true);
    expect(
      r.posts.every((p) => (p.target as { surfaceId: string }).surfaceId === "surface-7"),
    ).toBe(true);
  });

  it("builds services first, so the SettingsManager exists", async () => {
    const r = rig(SettingsManager.create(cwd, agentDir));
    await r.messages.open("s");
    expect(r.host.ensureSession).toHaveBeenCalled();
  });

  it("reports a failed read instead of dropping the request", async () => {
    const r = rig(SettingsManager.create(cwd, agentDir));
    r.host.ensureSession.mockRejectedValue(new Error("no services"));
    await r.messages.open("s");
    const state = find(r, "settings_state")[0]!;
    expect(state.snapshot).toBeNull();
    expect(state.error).toBe("no services");
    expect(find(r, "model_thinking_state")[0]!.error).toBe("no services");
  });
});

describe("write", () => {
  it("answers with the result, then sends the state read back without opening", async () => {
    const r = rig(SettingsManager.create(cwd, agentDir));
    await r.messages.write("s", "transport", { kind: "value", value: "sse" });
    expect(kinds(r)).toEqual(["settings_write_result", "settings_state"]);
    const result = find(r, "settings_write_result")[0]!;
    expect(result.key).toBe("transport");
    expect(result.outcome.ok).toBe(true);
    const state = find(r, "settings_state")[0]!;
    expect(state.open).toBeUndefined();
    expect(state.snapshot!.rows.find((row) => row.key === "transport")!.globalValue).toBe("sse");
    expect(readJson(settingsFile()).transport).toBe("sse");
  });

  it("writes a codemode row, keeps its sibling and sends the state read back from the file", async () => {
    writeJson(settingsFile(), { theme: "dark", codemode: { inlineBudget: 900 } });
    const r = rig(SettingsManager.create(cwd, agentDir));
    await r.messages.write("s", "codemode.mode", { kind: "value", value: "only" });
    expect(kinds(r)).toEqual(["settings_write_result", "settings_state"]);
    expect(find(r, "settings_write_result")[0]!.outcome.ok).toBe(true);
    expect(readJson(settingsFile())).toEqual({
      theme: "dark",
      codemode: { inlineBudget: 900, mode: "only" },
    });
    const rows = find(r, "settings_state")[0]!.snapshot!.rows;
    const mode = rows.find((row) => row.key === "codemode.mode")!;
    expect([mode.value, mode.options, mode.write]).toEqual(["only", ["on", "only"], "file-write"]);
    expect(rows.find((row) => row.key === "codemode.inlineBudget")!.value).toBe(900);
  });

  it("passes the asking surface's session port to the controller", async () => {
    const r = rig(SettingsManager.create(cwd, agentDir));
    const originPort = vi.spyOn(r.host, "originPort");
    await r.messages.write("surface-3", "transport", { kind: "value", value: "sse" });
    expect(originPort).toHaveBeenCalledWith("surface-3");
    expect(r.session.agent.transport).toBe("sse");
  });

  it("shows the file as it is after a failed write", async () => {
    const r = rig(SettingsManager.create(cwd, agentDir));
    writeText(settingsFile(), "{ broken");
    await r.messages.write("s", "transport", { kind: "value", value: "sse" });
    const result = find(r, "settings_write_result")[0]!;
    expect(result.outcome.ok).toBe(false);
    expect(fs.readFileSync(settingsFile(), "utf-8")).toBe("{ broken");
    const state = find(r, "settings_state")[0]!;
    expect(state.snapshot!.loadErrors.length).toBeGreaterThan(0);
    expect(state.snapshot!.loadErrors[0]!.scope).toBe("global");
  });

  it("rejects a malformed request without touching the file", async () => {
    const r = rig(SettingsManager.create(cwd, agentDir));
    const before = fs.readFileSync(settingsFile());
    const bad: unknown[] = [
      undefined,
      "sse",
      { kind: "toggle", enabled: "yes" },
      { kind: "tool-list", edit: { op: "replace", entries: [1] } },
      { kind: "tool-list", edit: { op: "drop" } },
      { kind: "tool-list" },
      { kind: "model-map", verb: "set", provider: "anthropic", modelId: "thinker", level: "high" },
    ];
    for (const request of bad) await r.messages.write("s", "transport", request);
    const results = find(r, "settings_write_result");
    expect(results).toHaveLength(bad.length);
    for (const result of results) {
      expect(!result.outcome.ok && result.outcome.reason).toBe("invalid");
    }
    expect(fs.readFileSync(settingsFile()).equals(before)).toBe(true);
  });

  it("does not take a key that is not a string", async () => {
    const r = rig(SettingsManager.create(cwd, agentDir));
    await r.messages.write("s", 42, { kind: "value", value: "sse" });
    const result = find(r, "settings_write_result")[0]!;
    expect(!result.outcome.ok && result.outcome.reason).toBe("invalid");
  });

  it("does not take a per-model request through settings_write", async () => {
    const r = rig(SettingsManager.create(cwd, agentDir));
    await r.messages.write("s", "modelThinkingLevels", {
      kind: "model-map",
      verb: "set",
      provider: "anthropic",
      modelId: "thinker",
      level: "high",
    });
    const outcome = find(r, "settings_write_result")[0]!.outcome;
    expect(!outcome.ok && outcome.reason).toBe("invalid");
    expect(readJson(settingsFile()).modelThinkingLevels).toBeUndefined();
    expect(r.session.setThinkingLevel).not.toHaveBeenCalled();
  });

  it("refuses to write the per-model map through a plain value request", async () => {
    const r = rig(SettingsManager.create(cwd, agentDir));
    await r.messages.write("s", "modelThinkingLevels", { kind: "value", value: { a: "high" } });
    const result = find(r, "settings_write_result")[0]!;
    expect(result.outcome.ok).toBe(false);
    expect(readJson(settingsFile()).modelThinkingLevels).toBeUndefined();
  });

  it.each([
    ["shellPath", "/bin/sh"],
    ["codemode", true],
    ["mcp", true],
  ])("treats %s as no row and leaves settings.json and VS Code alone", async (key, value) => {
    writeJson(settingsFile(), { codemode: { mode: "only" }, extensions: ["-builtin:mcp"] });
    const before = fs.readFileSync(settingsFile());
    const r = rig(SettingsManager.create(cwd, agentDir));
    await r.messages.write("s", key, { kind: "value", value });
    const outcome = find(r, "settings_write_result")[0]!.outcome;
    expect(!outcome.ok && outcome.reason).toBe("unknown-key");
    expect(fs.readFileSync(settingsFile()).equals(before)).toBe(true);
    expect(r.vscodeUpdate).not.toHaveBeenCalled();
  });

  it("runs overlapping operations one at a time, in the order they came", async () => {
    const r = rig(SettingsManager.create(cwd, agentDir));
    const first = r.messages.write("s", "transport", { kind: "value", value: "sse" });
    const second = r.messages.write("s", "cacheWarming", { kind: "value", value: "idle" });
    await Promise.all([first, second]);
    expect(kinds(r)).toEqual([
      "settings_write_result",
      "settings_state",
      "settings_write_result",
      "settings_state",
    ]);
    expect(find(r, "settings_write_result").map((m) => m.key)).toEqual([
      "transport",
      "cacheWarming",
    ]);
    const saved = readJson(settingsFile());
    expect(saved.transport).toBe("sse");
    expect(saved.cacheWarming).toBe("idle");
  });

  it("keeps working after an operation threw", async () => {
    const r = rig(SettingsManager.create(cwd, agentDir));
    r.host.ensureSession.mockRejectedValueOnce(new Error("boom"));
    await r.messages.write("s", "transport", { kind: "value", value: "sse" });
    const first = find(r, "settings_write_result")[0]!;
    expect(first.outcome.ok).toBe(false);
    await r.messages.write("s", "transport", { kind: "value", value: "sse" });
    expect(find(r, "settings_write_result")[1]!.outcome.ok).toBe(true);
  });
});

describe("write of a VS Code setting row", () => {
  const vscodeRows = buildVscodeRows({
    contributes: {
      configuration: [
        {
          properties: {
            "pi.subagent.enabled": { type: "boolean", default: false },
            "pi.experimental.modelsDevImport": { type: "boolean", default: false },
          },
        },
      ],
    },
  });
  const surfaces: Record<string, SettingsSurface> = { "face-1": "vscode", "page-1": "page" };
  const origins = Object.keys(surfaces);

  function vscodeRig() {
    return rig(SettingsManager.create(cwd, agentDir), [], { vscodeRows, surfaces });
  }

  it("tells the controller, for each write, the kind of surface that sent it", async () => {
    const r = vscodeRig();
    const write = vi.spyOn(r.controller, "write");
    for (const origin of ["page-1", "face-1", "page-1"]) {
      await r.messages.write(origin, "pi.subagent.enabled", { kind: "value", value: true });
    }
    expect(r.host.surfaceKind.mock.calls.map((call) => call[0])).toEqual([
      "page-1",
      "face-1",
      "page-1",
    ]);
    expect(write.mock.calls.map((call) => call[2]?.surface)).toEqual(["page", "vscode", "page"]);
  });

  it.each(origins)("writes an editable row for %s and answers that surface", async (origin) => {
    const r = vscodeRig();
    await r.messages.write(origin, "pi.subagent.enabled", { kind: "value", value: true });
    await r.messages.write(origin, "pi.subagent.enabled", { kind: "reset" });
    expect(r.vscodeUpdate.mock.calls).toEqual([
      ["pi.subagent.enabled", true],
      ["pi.subagent.enabled", undefined],
    ]);
    const results = find(r, "settings_write_result");
    expect(results.map((m) => m.outcome.ok)).toEqual([true, true]);
    expect(kinds(r)).toEqual([
      "settings_write_result",
      "settings_state",
      "settings_write_result",
      "settings_state",
    ]);
    expect(r.posts.every((p) => (p.target as { surfaceId: string }).surfaceId === origin)).toBe(
      true,
    );
  });

  it.each(origins)(
    "refuses a read-only row for %s, for a write and for a reset",
    async (origin) => {
      const r = vscodeRig();
      await r.messages.write(origin, "pi.experimental.modelsDevImport", {
        kind: "value",
        value: true,
      });
      await r.messages.write(origin, "pi.experimental.modelsDevImport", { kind: "reset" });
      const results = find(r, "settings_write_result");
      expect(results).toHaveLength(2);
      for (const result of results) {
        expect(!result.outcome.ok && result.outcome.reason).toBe("readonly");
        expect(!result.outcome.ok && result.outcome.vscodeKey).toBe(
          "pi.experimental.modelsDevImport",
        );
      }
      expect(r.vscodeUpdate).not.toHaveBeenCalled();
      expect(kinds(r)).toEqual([
        "settings_write_result",
        "settings_state",
        "settings_write_result",
        "settings_state",
      ]);
    },
  );

  it("sends the VS Code setting views with the state, showing the value just written", async () => {
    const store: Record<string, unknown> = { "pi.subagent.enabled": false };
    const r = rig(SettingsManager.create(cwd, agentDir), [], {
      vscodeRows,
      surfaces,
      vscodeStore: store,
    });

    await r.messages.open("face-1");
    await r.messages.write("face-1", "pi.subagent.enabled", { kind: "value", value: true });
    await r.messages.write("face-1", "pi.subagent.enabled", { kind: "reset" });

    expect(
      find(r, "settings_state").map((state) =>
        state.snapshot!.vscodeRows.map((row) => [row.key, row.value, row.reflect]),
      ),
    ).toEqual([
      [
        ["pi.subagent.enabled", false, "subagent-rebuild"],
        ["pi.experimental.modelsDevImport", undefined, "next-use"],
      ],
      [
        ["pi.subagent.enabled", true, "subagent-rebuild"],
        ["pi.experimental.modelsDevImport", undefined, "next-use"],
      ],
      [
        ["pi.subagent.enabled", undefined, "subagent-rebuild"],
        ["pi.experimental.modelsDevImport", undefined, "next-use"],
      ],
    ]);
  });

  it("does not write a settings.json key through the VS Code rows", async () => {
    const r = vscodeRig();
    await r.messages.write("face-1", "transport", { kind: "value", value: "sse" });
    expect(find(r, "settings_write_result")[0]!.outcome.ok).toBe(true);
    expect(r.vscodeUpdate).not.toHaveBeenCalled();
    expect(readJson(settingsFile()).transport).toBe("sse");
  });

  it("refuses a page that writes the proxy origins, so a page cannot add its own origin", async () => {
    const rows = buildVscodeRows({
      contributes: {
        configuration: [
          {
            properties: {
              "pi.browserAccess.power.origins": {
                type: "array",
                items: { type: "string" },
                default: [],
                scope: "machine",
              },
            },
          },
        ],
      },
    });
    const r = rig(SettingsManager.create(cwd, agentDir), [], { vscodeRows: rows, surfaces });

    await r.messages.write("page-1", "pi.browserAccess.power.origins", {
      kind: "value",
      value: ["https://evil.example"],
    });

    const result = find(r, "settings_write_result")[0]!;
    expect(!result.outcome.ok && result.outcome.reason).toBe("readonly");
    expect(r.vscodeUpdate).not.toHaveBeenCalled();
  });
});

describe("the state each surface is sent for the VS Code setting rows", () => {
  const vscodeRows = buildVscodeRows({
    contributes: {
      configuration: [
        {
          properties: {
            "pi.subagent.enabled": { type: "boolean", default: false },
            "pi.experimental.modelsDevImport": { type: "boolean", default: false },
            "pi.gitCheckpoint.autoLimit": { type: ["number", "string"], default: 50 },
          },
        },
      ],
    },
  });
  const surfaces: Record<string, SettingsSurface> = { "face-1": "vscode", "page-1": "page" };

  function vscodeRig() {
    return rig(SettingsManager.create(cwd, agentDir), [], { vscodeRows, surfaces });
  }

  function accessOf(state: Extract<ViewBoundMsg, { kind: "settings_state" }>) {
    return state.snapshot!.vscodeRows.map((row) => [
      row.key,
      row.editable,
      row.openInVscode,
      row.readOnlyReason,
    ]);
  }

  it("tells a face of VS Code which rows it edits and gives it a button for each row it does not", async () => {
    const r = vscodeRig();
    await r.messages.open("face-1");
    expect(accessOf(find(r, "settings_state")[0]!)).toEqual([
      ["pi.subagent.enabled", true, false, null],
      ["pi.experimental.modelsDevImport", false, true, "experimental"],
      ["pi.gitCheckpoint.autoLimit", false, true, "unsupported-type"],
    ]);
  });

  it("tells a page which rows it edits and gives it no button", async () => {
    const r = vscodeRig();
    await r.messages.open("page-1");
    expect(accessOf(find(r, "settings_state")[0]!)).toEqual([
      ["pi.subagent.enabled", true, false, null],
      ["pi.experimental.modelsDevImport", false, false, "experimental"],
      ["pi.gitCheckpoint.autoLimit", false, false, "unsupported-type"],
    ]);
  });

  it("answers each surface with the state of its own kind when both open one after the other", async () => {
    const r = vscodeRig();
    await r.messages.open("face-1");
    await r.messages.open("page-1");
    await r.messages.open("face-1");
    const buttons = find(r, "settings_state").map((state) =>
      state.snapshot!.vscodeRows.map((row) => row.openInVscode),
    );
    expect(buttons).toEqual([
      [false, true, true],
      [false, false, false],
      [false, true, true],
    ]);
    expect(r.posts.map((p) => (p.target as { surfaceId: string }).surfaceId)).toEqual([
      "face-1",
      "face-1",
      "page-1",
      "page-1",
      "face-1",
      "face-1",
    ]);
  });

  it("sends the state read back after a write with the flags of the surface that wrote", async () => {
    const r = vscodeRig();
    await r.messages.write("page-1", "pi.subagent.enabled", { kind: "value", value: true });
    await r.messages.write("face-1", "pi.subagent.enabled", { kind: "value", value: true });
    const buttons = find(r, "settings_state").map((state) =>
      state.snapshot!.vscodeRows.map((row) => row.openInVscode),
    );
    expect(buttons).toEqual([
      [false, false, false],
      [false, true, true],
    ]);
  });

  it("asks the controller for the snapshot of the kind of surface that asked", async () => {
    const r = vscodeRig();
    const snapshot = vi.spyOn(r.controller, "snapshot");
    await r.messages.open("face-1");
    await r.messages.open("page-1");
    await r.messages.write("page-1", "pi.subagent.enabled", { kind: "value", value: true });
    await r.messages.write("face-1", "pi.subagent.enabled", { kind: "reset" });
    expect(snapshot.mock.calls.map((call) => call[0])).toEqual([
      "vscode",
      "page",
      "page",
      "vscode",
    ]);
  });

  it("asks the host for the kind of the asking surface once for an open and once for a write", async () => {
    const r = vscodeRig();
    await r.messages.open("face-1");
    expect(r.host.surfaceKind.mock.calls.map((call) => call[0])).toEqual(["face-1"]);
    await r.messages.write("page-1", "pi.subagent.enabled", { kind: "value", value: true });
    expect(r.host.surfaceKind.mock.calls.map((call) => call[0])).toEqual(["face-1", "page-1"]);
  });

  it("sends a surface that the host reports as a page the state of a page, whatever its id", async () => {
    const r = vscodeRig();
    r.host.surfaceKind.mockReturnValue("page");
    await r.messages.open("elsewhere");
    expect(find(r, "settings_state")[0]!.snapshot!.vscodeRows.some((row) => row.openInVscode)).toBe(
      false,
    );
  });
});

describe("the guard settings a page may not change, sent through the message layer", () => {
  const surfaces: Record<string, SettingsSurface> = { "face-1": "vscode", "page-1": "page" };
  const guards: [string, unknown][] = [
    ["pi.permissionGate.enabled", true],
    ["pi.shellGuard.nonGitBash", "warn"],
    ["pi.oauth.callbackHost", "0.0.0.0"],
  ];
  const accepted: [string, unknown][] = [["pi.claudeAgentSdk.strictMcpConfig", false]];

  function guardRig() {
    return rig(SettingsManager.create(cwd, agentDir), [], { vscodeRows: manifestRows, surfaces });
  }

  it.each(guards)(
    "refuses %s to a page for a write and for a reset, and tells that page so",
    async (key, written) => {
      const r = guardRig();
      await r.messages.write("page-1", key, { kind: "value", value: written });
      await r.messages.write("page-1", key, { kind: "reset" });
      const results = find(r, "settings_write_result");
      expect(results).toHaveLength(2);
      for (const result of results) {
        expect(!result.outcome.ok && result.outcome.reason).toBe("readonly");
        expect(!result.outcome.ok && result.outcome.vscodeKey).toBe(key);
      }
      expect(r.vscodeUpdate).not.toHaveBeenCalled();
    },
  );

  it.each(guards)(
    "stores %s for a face of VS Code in a local window for a write and for a reset, under its full key",
    async (key, written) => {
      const r = guardRig();
      await r.messages.write("face-1", key, { kind: "value", value: written });
      await r.messages.write("face-1", key, { kind: "reset" });
      expect(find(r, "settings_write_result").map((m) => m.outcome.ok)).toEqual([true, true]);
      expect(r.vscodeUpdate.mock.calls).toEqual([
        [key, written],
        [key, undefined],
      ]);
    },
  );

  it.each(guards)(
    "sends a page the state in which %s is not editable, and a face the state in which it is",
    async (key) => {
      const r = guardRig();
      await r.messages.open("page-1");
      await r.messages.open("face-1");
      const [page, face] = find(r, "settings_state").map(
        (state) => state.snapshot!.vscodeRows.find((row) => row.key === key)!,
      );
      expect([page!.editable, page!.readOnlyReason, page!.openInVscode]).toEqual([
        false,
        "page-guard",
        false,
      ]);
      expect([face!.editable, face!.readOnlyReason, face!.openInVscode]).toEqual([
        true,
        null,
        false,
      ]);
    },
  );

  it.each(accepted)("stores %s for a page for a write and for a reset", async (key, written) => {
    const r = guardRig();
    await r.messages.write("page-1", key, { kind: "value", value: written });
    await r.messages.write("page-1", key, { kind: "reset" });
    expect(find(r, "settings_write_result").map((m) => m.outcome.ok)).toEqual([true, true]);
    expect(r.vscodeUpdate.mock.calls).toEqual([
      [key, written],
      [key, undefined],
    ]);
  });
});

describe("machine-scoped settings in a remote window, sent through the message layer", () => {
  const surfaces: Record<string, SettingsSurface> = { "face-1": "vscode", "page-1": "page" };
  const machine: [string, unknown][] = [
    ["pi.claudeAgentSdk.strictMcpConfig", false],
    ["pi.shellGuard.nonGitBash", "warn"],
    ["pi.childSession.stopGraceSeconds", 5],
  ];

  function windowRig(remoteWindow: boolean) {
    return rig(SettingsManager.create(cwd, agentDir), [], {
      vscodeRows: manifestRows,
      surfaces,
      remoteWindow,
    });
  }

  it.each(machine)(
    "refuses %s to a face of VS Code for a write and for a reset, and tells that face so",
    async (key, written) => {
      const r = windowRig(true);
      await r.messages.write("face-1", key, { kind: "value", value: written });
      await r.messages.write("face-1", key, { kind: "reset" });
      const results = find(r, "settings_write_result");
      expect(results).toHaveLength(2);
      for (const result of results) {
        expect(!result.outcome.ok && result.outcome.reason).toBe("readonly");
        expect(!result.outcome.ok && result.outcome.vscodeKey).toBe(key);
      }
      expect(r.vscodeUpdate).not.toHaveBeenCalled();
    },
  );

  it.each(machine)(
    "stores %s for a face of VS Code in a local window, under its full key",
    async (key, written) => {
      const r = windowRig(false);
      await r.messages.write("face-1", key, { kind: "value", value: written });
      await r.messages.write("face-1", key, { kind: "reset" });
      expect(find(r, "settings_write_result").map((m) => m.outcome.ok)).toEqual([true, true]);
      expect(r.vscodeUpdate.mock.calls).toEqual([
        [key, written],
        [key, undefined],
      ]);
    },
  );

  it("still stores a setting that is not machine-scoped for a face of VS Code in a remote window", async () => {
    const r = windowRig(true);
    await r.messages.write("face-1", "pi.subagent.enabled", { kind: "value", value: true });
    expect(find(r, "settings_write_result").map((m) => m.outcome.ok)).toEqual([true]);
    expect(r.vscodeUpdate.mock.calls).toEqual([["pi.subagent.enabled", true]]);
  });

  it.each(machine)(
    "sends a face of VS Code the state in which %s is not editable and has the button, in a remote window",
    async (key) => {
      const r = windowRig(true);
      await r.messages.open("face-1");
      const row = find(r, "settings_state")[0]!.snapshot!.vscodeRows.find((x) => x.key === key)!;
      expect([row.editable, row.readOnlyReason, row.openInVscode]).toEqual([
        false,
        "remote-machine",
        true,
      ]);
    },
  );

  it.each(machine)(
    "sends a face of VS Code the state in which %s is editable and has no button, in a local window",
    async (key) => {
      const r = windowRig(false);
      await r.messages.open("face-1");
      const row = find(r, "settings_state")[0]!.snapshot!.vscodeRows.find((x) => x.key === key)!;
      expect([row.editable, row.readOnlyReason, row.openInVscode]).toEqual([true, null, false]);
    },
  );

  it.each(machine)(
    "sends the state of the write's own window after a write of %s",
    async (key, written) => {
      const r = windowRig(true);
      await r.messages.write("face-1", key, { kind: "value", value: written });
      const row = find(r, "settings_state")[0]!.snapshot!.vscodeRows.find((x) => x.key === key)!;
      expect([row.editable, row.readOnlyReason]).toEqual([false, "remote-machine"]);
    },
  );

  it.each(machine)("opens %s from a face of VS Code in a remote window, on its full key", (key) => {
    const r = windowRig(true);
    expect(r.messages.openVscodeSetting("face-1", key)).toBe(true);
    expect(r.host.openVscodeSetting.mock.calls).toEqual([[key]]);
  });

  it.each(machine)("does not open %s from a face of VS Code in a local window", (key) => {
    const r = windowRig(false);
    expect(r.messages.openVscodeSetting("face-1", key)).toBe(false);
    expect(r.host.openVscodeSetting).not.toHaveBeenCalled();
  });

  it.each(machine)("does not open %s from a page, in a remote window", (key) => {
    const r = windowRig(true);
    expect(r.messages.openVscodeSetting("page-1", key)).toBe(false);
    expect(r.host.openVscodeSetting).not.toHaveBeenCalled();
  });
});

describe("parseSettingsWriteRequest", () => {
  it("accepts the three request kinds the panel sends", () => {
    expect(parseSettingsWriteRequest({ kind: "value", value: 3 })).toEqual({
      kind: "value",
      value: 3,
    });
    expect(parseSettingsWriteRequest({ kind: "toggle", enabled: false })).toEqual({
      kind: "toggle",
      enabled: false,
    });
    expect(
      parseSettingsWriteRequest({ kind: "tool-list", edit: { op: "add", entry: "+x", extra: 1 } }),
    ).toEqual({ kind: "tool-list", edit: { op: "add", entry: "+x" } });
    expect(parseSettingsWriteRequest({ kind: "tool-list", edit: { op: "reset" } })).toEqual({
      kind: "tool-list",
      edit: { op: "reset" },
    });
  });
});

describe("parseSettingsWriteRequest decision-role", () => {
  it("accepts a set with a provider and a model id and a clear, and drops anything else", () => {
    expect(
      parseSettingsWriteRequest({
        kind: "decision-role",
        verb: "set",
        provider: "local-decider",
        modelId: "m",
        extra: 1,
      }),
    ).toEqual({ kind: "decision-role", verb: "set", provider: "local-decider", modelId: "m" });
    expect(
      parseSettingsWriteRequest({ kind: "decision-role", verb: "clear", provider: "x" }),
    ).toEqual({
      kind: "decision-role",
      verb: "clear",
    });
  });

  it.each([
    { kind: "decision-role" },
    { kind: "decision-role", verb: "toggle" },
    { kind: "decision-role", verb: "set" },
    { kind: "decision-role", verb: "set", provider: "p" },
    { kind: "decision-role", verb: "set", provider: 1, modelId: "m" },
    { kind: "decision-role", verb: "set", provider: "p", modelId: null },
  ])("refuses %j", (raw) => {
    expect(parseSettingsWriteRequest(raw)).toBeUndefined();
  });
});

describe("decision server check", () => {
  const servers = [{ name: "local-decider", url: "http://127.0.0.1:8080", models: ["m"] }];

  function serverStore() {
    return {
      "pi.decisionModels.servers": servers,
      "pi.decisionModels.roles": {},
    };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("answers the asking surface alone with what the server named in the setting serves", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/health")
          ? new Response("{}", { status: 200 })
          : new Response(
              JSON.stringify({
                data: [{ id: "m", architecture: { output_modalities: ["decisions"] } }],
              }),
              { status: 200 },
            ),
      ),
    );
    const r = rig(SettingsManager.inMemory(), [], { vscodeStore: serverStore() });
    await r.messages.checkDecisionServer("page-1", "local-decider");
    expect(r.posts).toEqual([
      {
        target: { to: "surface", surfaceId: "page-1" },
        event: {
          kind: "decision_server_check_result",
          name: "local-decider",
          result: { kind: "decision", models: ["m"] },
        },
      },
    ]);
  });

  it("asks nobody for a name the setting does not hold, or one that is not a string", async () => {
    const fetchStub = vi.fn();
    vi.stubGlobal("fetch", fetchStub);
    const r = rig(SettingsManager.inMemory(), [], { vscodeStore: serverStore() });
    await r.messages.checkDecisionServer("page-1", "http://169.254.169.254/");
    await r.messages.checkDecisionServer("page-1", 7);
    expect(fetchStub).not.toHaveBeenCalled();
    expect(find(r, "decision_server_check_result").map((e) => [e.name, e.result])).toEqual([
      ["http://169.254.169.254/", { kind: "unknown_server" }],
      ["", { kind: "unknown_server" }],
    ]);
  });

  it("refuses to move a decision server for a page: tells the user, writes nothing, sends a fresh snapshot", async () => {
    const r = rig(SettingsManager.inMemory(), [], {
      vscodeStore: serverStore(),
      surfaces: { "page-1": "page" },
    });
    await r.messages.moveDecisionServer("page-1", "local-decider");
    expect(r.host.notify).toHaveBeenCalledWith(
      "error",
      expect.stringContaining("from VS Code only"),
    );
    expect(find(r, "settings_state")).toHaveLength(1);
    expect(r.vscodeUpdate).not.toHaveBeenCalled();
  });

  it("does not wait for a write that is still running", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 })),
    );
    const r = rig(SettingsManager.inMemory(), [], { vscodeStore: serverStore() });
    let release: () => void = () => {};
    r.host.ensureSession.mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const open = r.messages.open("face-1");
    await r.messages.checkDecisionServer("face-1", "local-decider");
    expect(find(r, "decision_server_check_result")).toHaveLength(1);
    release();
    await open;
  });
});

describe("parseSettingsWriteRequest reset", () => {
  it("accepts a reset and drops anything else the message carries", () => {
    expect(parseSettingsWriteRequest({ kind: "reset", value: 3, extra: true })).toEqual({
      kind: "reset",
    });
  });
});

describe("open VS Code setting", () => {
  it.each([
    "pi.shellPath",
    "pi.codemode.enabled",
    "pi.mcp.enabled",
    "pi.autoCompact",
    "pi.steeringMode",
    "pi.notARow",
    "workbench.colorTheme",
    "transport",
    7,
    undefined,
  ])("does not open %s from a panel that lists no VS Code setting rows", (key) => {
    const r = rig(SettingsManager.inMemory());
    expect(r.messages.openVscodeSetting("face-1", key)).toBe(false);
    expect(r.host.openVscodeSetting).not.toHaveBeenCalled();
  });

  describe("in a panel that lists the VS Code setting rows of the manifest", () => {
    const surfaces: Record<string, SettingsSurface> = { "face-1": "vscode", "page-1": "page" };

    function manifestRig() {
      return rig(SettingsManager.inMemory(), [], { vscodeRows: manifestRows, surfaces });
    }

    it.each([
      "pi.experimental.modelsDevImport",
      "pi.browserAccess.power.origins",
      "pi.workspaceSandbox.allowedPaths",
      "pi.gitCheckpoint.autoLimit",
      "pi.claudeAgentSdk.settingSources",
      "pi.subagent.explicitModels",
    ])("opens the read-only row %s from a face of VS Code, on its full key", (key) => {
      const r = manifestRig();
      expect(r.messages.openVscodeSetting("face-1", key)).toBe(true);
      expect(r.host.openVscodeSetting.mock.calls).toEqual([[key]]);
    });

    it.each(["pi.experimental.modelsDevImport", "pi.workspaceSandbox.allowedPaths"])(
      "does not open the read-only row %s from a page",
      (key) => {
        const r = manifestRig();
        expect(r.messages.openVscodeSetting("page-1", key)).toBe(false);
        expect(r.host.openVscodeSetting).not.toHaveBeenCalled();
      },
    );

    it.each(["pi.shellPath", "pi.codemode.enabled", "pi.mcp.enabled", "pi.subagent.enabled"])(
      "does not open %s, a row a face of VS Code edits, from that face or from a page",
      (key) => {
        const r = manifestRig();
        expect(r.messages.openVscodeSetting("face-1", key)).toBe(false);
        expect(r.messages.openVscodeSetting("page-1", key)).toBe(false);
        expect(r.host.openVscodeSetting).not.toHaveBeenCalled();
      },
    );

    it.each([
      "pi.notInTheManifest",
      "pi.autoCompact",
      "experimental.modelsDevImport",
      "pi.pi.experimental.modelsDevImport",
      "pi.",
      "",
      "workbench.colorTheme",
      "transport",
      7,
      null,
      undefined,
    ])("does not open %j, which is no VS Code row", (key) => {
      const r = manifestRig();
      expect(r.messages.openVscodeSetting("face-1", key)).toBe(false);
      expect(r.host.openVscodeSetting).not.toHaveBeenCalled();
    });

    it("asks the host for the kind of the surface that sent each request", () => {
      const r = manifestRig();
      r.messages.openVscodeSetting("page-1", "pi.experimental.modelsDevImport");
      r.messages.openVscodeSetting("face-1", "pi.experimental.modelsDevImport");
      r.messages.openVscodeSetting("page-1", "pi.experimental.modelsDevImport");
      expect(r.host.surfaceKind.mock.calls.map((call) => call[0])).toEqual([
        "page-1",
        "face-1",
        "page-1",
      ]);
      expect(r.host.openVscodeSetting).toHaveBeenCalledTimes(1);
    });
  });
});

describe("per-model thinking level", () => {
  it("sets a level, updates the origin session, and refreshes the list", async () => {
    const r = rig(SettingsManager.create(cwd, agentDir));
    await r.messages.writeModelThinking("s", "set", "anthropic", "thinker", "high");
    expect(kinds(r)).toEqual(["model_thinking_result", "model_thinking_state"]);
    const result = find(r, "model_thinking_result")[0]!;
    expect(result).toMatchObject({ verb: "set", provider: "anthropic", modelId: "thinker" });
    expect(result.outcome.ok).toBe(true);
    expect(readJson(settingsFile()).modelThinkingLevels).toEqual({ "anthropic/thinker": "high" });
    expect(r.session.setThinkingLevel).toHaveBeenCalledWith("high");
    expect(r.port.saveSettingsForSession).toHaveBeenCalledTimes(1);
    const row = find(r, "model_thinking_state")[0]!.list!.rows.find((x) => x.id === "thinker")!;
    expect(row.globalLevel).toBe("high");
  });

  it("clears a level and refreshes the list", async () => {
    writeJson(settingsFile(), { modelThinkingLevels: { "anthropic/thinker": "low" } });
    const r = rig(SettingsManager.create(cwd, agentDir));
    await r.messages.writeModelThinking("s", "clear", "anthropic", "thinker");
    expect(find(r, "model_thinking_result")[0]!.outcome.ok).toBe(true);
    expect(readJson(settingsFile()).modelThinkingLevels).toBeUndefined();
    const row = find(r, "model_thinking_state")[0]!.list!.rows.find((x) => x.id === "thinker")!;
    expect(row.globalLevel).toBeUndefined();
  });

  it("never sends a model switch", async () => {
    const r = rig(SettingsManager.create(cwd, agentDir));
    await r.messages.open("s");
    await r.messages.writeModelThinking("s", "set", "anthropic", "thinker", "high");
    await r.messages.writeModelThinking("s", "clear", "anthropic", "thinker");
    expect(kinds(r)).toContain("model_thinking_result");
    expect(kinds(r)).toContain("settings_state");
    const allowed = new Set([
      "settings_state",
      "model_thinking_state",
      "model_thinking_result",
      "settings_write_result",
    ]);
    expect(kinds(r).every((k) => allowed.has(k))).toBe(true);
  });

  it("rejects a missing provider, model id or level", async () => {
    const r = rig(SettingsManager.create(cwd, agentDir));
    await r.messages.writeModelThinking("s", "set", "", "thinker", "high");
    await r.messages.writeModelThinking("s", "set", "anthropic", 5, "high");
    await r.messages.writeModelThinking("s", "set", "anthropic", "thinker", undefined);
    const results = find(r, "model_thinking_result");
    expect(results).toHaveLength(3);
    for (const result of results) {
      expect(!result.outcome.ok && result.outcome.reason).toBe("invalid");
    }
    expect(readJson(settingsFile()).modelThinkingLevels).toBeUndefined();
  });

  it("refuses a level the model does not support", async () => {
    const r = rig(SettingsManager.create(cwd, agentDir));
    await r.messages.writeModelThinking("s", "set", "local", "plain-model", "high");
    const outcome = find(r, "model_thinking_result")[0]!.outcome;
    expect(!outcome.ok && outcome.reason).toBe("unsupported-level");
    expect(r.session.setThinkingLevel).not.toHaveBeenCalled();
  });
});

function layerWarnings(outcome: SettingsWriteOutcomeInfo) {
  expect(outcome.ok).toBe(true);
  return outcome.ok ? (outcome.layerWarnings ?? []) : [];
}

function priorErrors(outcome: SettingsWriteOutcomeInfo) {
  expect(outcome.ok).toBe(true);
  return outcome.ok ? outcome.priorErrors : [];
}

function failedOutcome(outcome: SettingsWriteOutcomeInfo) {
  expect(outcome.ok).toBe(false);
  if (outcome.ok) throw new Error("expected a failed write");
  return outcome;
}

describe("when only the project settings file is corrupt", () => {
  function projectFile(): string {
    return path.join(cwd, ".pi", "settings.json");
  }

  function projectBroken(): { r: Rig; other: SettingsManager } {
    writeJson(settingsFile(), { theme: "dark" });
    writeText(projectFile(), "{ broken");
    const other = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const r = rig(SettingsManager.create(cwd, agentDir, { projectTrusted: true }), [other]);
    return { r, other };
  }

  it("saves a setter write with the read error as a warning, applies it and reloads the other instances", async () => {
    const { r, other } = projectBroken();
    await r.messages.write("s", "transport", { kind: "value", value: "sse" });
    const warnings = layerWarnings(find(r, "settings_write_result")[0]!.outcome);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ scope: "project", path: projectFile() });
    expect(warnings[0]!.message.length).toBeGreaterThan(0);
    expect(readJson(settingsFile()).transport).toBe("sse");
    expect(r.session.agent.transport).toBe("sse");
    expect(other.getGlobalSettings().transport).toBe("sse");
    const state = find(r, "settings_state")[0]!.snapshot!;
    expect(state.rows.find((row) => row.key === "transport")!.globalValue).toBe("sse");
    expect(state.loadErrors.map((e) => e.scope)).toEqual(["project"]);
  });

  it("applies a session-setter value to the live session although the project file is unreadable", async () => {
    const { r } = projectBroken();
    await r.messages.write("s", "cacheWarming", { kind: "value", value: "off" });
    expect(layerWarnings(find(r, "settings_write_result")[0]!.outcome)).toHaveLength(1);
    expect(r.session.setCacheWarmingMode).toHaveBeenCalledWith("off");
  });

  it("saves a tool-list write and reports the read error once", async () => {
    const { r, other } = projectBroken();
    await r.messages.write("s", "defaultTools", {
      kind: "tool-list",
      edit: { op: "add", entry: "+x" },
    });
    const warnings = layerWarnings(find(r, "settings_write_result")[0]!.outcome);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ scope: "project", path: projectFile() });
    expect(readJson(settingsFile()).defaultTools).toEqual(["+x"]);
    expect(other.getGlobalSettings().defaultTools).toEqual(["+x"]);
  });

  it("saves a model thinking level set and clear and applies the level to the asking session", async () => {
    const { r, other } = projectBroken();
    await r.messages.writeModelThinking("s", "set", "anthropic", "thinker", "high");
    const results = find(r, "model_thinking_result");
    expect(layerWarnings(results[0]!.outcome)).toHaveLength(1);
    expect(readJson(settingsFile()).modelThinkingLevels["anthropic/thinker"]).toBe("high");
    expect(r.session.setThinkingLevel).toHaveBeenCalledWith("high");
    expect(r.port.saveSettingsForSession).toHaveBeenCalledTimes(1);
    expect(other.getGlobalSettings().modelThinkingLevels?.["anthropic/thinker"]).toBe("high");

    await r.messages.writeModelThinking("s", "clear", "anthropic", "thinker");
    expect(layerWarnings(find(r, "model_thinking_result")[1]!.outcome)).toHaveLength(1);
    expect(readJson(settingsFile()).modelThinkingLevels?.["anthropic/thinker"]).toBeUndefined();
    expect(other.getGlobalSettings().modelThinkingLevels?.["anthropic/thinker"]).toBeUndefined();
  });

  it("does not list the unreadable project file as an earlier write failure", async () => {
    const setter = projectBroken().r;
    await setter.messages.write("s", "transport", { kind: "value", value: "sse" });
    const toolList = projectBroken().r;
    await toolList.messages.write("s", "defaultTools", {
      kind: "tool-list",
      edit: { op: "add", entry: "+x" },
    });
    const model = projectBroken().r;
    await model.messages.writeModelThinking("s", "set", "anthropic", "thinker", "high");
    const outcomes = [
      find(setter, "settings_write_result")[0]!.outcome,
      find(toolList, "settings_write_result")[0]!.outcome,
      find(model, "model_thinking_result")[0]!.outcome,
    ];
    for (const outcome of outcomes) expect(priorErrors(outcome)).toEqual([]);
  });

  it("stops warning once the project file is readable again", async () => {
    const { r } = projectBroken();
    await r.messages.write("s", "transport", { kind: "value", value: "sse" });
    writeJson(projectFile(), { theme: "dark" });
    await r.messages.write("s", "transport", { kind: "value", value: "websocket" });
    await r.messages.write("s", "defaultTools", {
      kind: "tool-list",
      edit: { op: "add", entry: "+x" },
    });
    const results = find(r, "settings_write_result");
    expect(layerWarnings(results[0]!.outcome)).toHaveLength(1);
    expect(layerWarnings(results[1]!.outcome)).toEqual([]);
    expect(layerWarnings(results[2]!.outcome)).toEqual([]);
  });
});

describe("errors queued before a write", () => {
  it("lists an earlier error of the global file as a prior error and the unreadable project file as a warning", async () => {
    writeText(settingsFile(), "{ broken");
    writeText(path.join(cwd, ".pi", "settings.json"), "[1, 2");
    const sm = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    writeJson(settingsFile(), { theme: "dark" });
    const r = rig(sm);
    await r.messages.write("s", "transport", { kind: "value", value: "sse" });
    const outcome = find(r, "settings_write_result")[0]!.outcome;
    expect(priorErrors(outcome).map((e) => e.scope)).toEqual(["global"]);
    expect(layerWarnings(outcome).map((e) => e.scope)).toEqual(["project"]);
    expect(readJson(settingsFile()).transport).toBe("sse");
  });
});

describe("when the global settings file is corrupt", () => {
  function bothBroken(): { r: Rig; other: SettingsManager } {
    writeText(settingsFile(), "{ broken");
    writeText(path.join(cwd, ".pi", "settings.json"), "[1, 2");
    const other = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const r = rig(SettingsManager.create(cwd, agentDir, { projectTrusted: true }), [other]);
    return { r, other };
  }

  function expectMessageFromGlobalErrorsOnly(outcome: ReturnType<typeof failedOutcome>): void {
    const globalErrors = outcome.errors.filter((e) => e.scope === "global");
    const projectErrors = outcome.errors.filter((e) => e.scope === "project");
    expect(globalErrors.length).toBeGreaterThan(0);
    expect(projectErrors.length).toBeGreaterThan(0);
    for (const error of globalErrors) expect(outcome.message).toContain(error.message);
    for (const error of projectErrors) expect(outcome.message).not.toContain(error.message);
  }

  it("fails a setter write and applies nothing, whatever the project file holds", async () => {
    const { r } = bothBroken();
    await r.messages.write("s", "transport", { kind: "value", value: "sse" });
    const outcome = failedOutcome(find(r, "settings_write_result")[0]!.outcome);
    expect(outcome.reason).toBe("write-failed");
    expectMessageFromGlobalErrorsOnly(outcome);
    expect(fs.readFileSync(settingsFile(), "utf-8")).toBe("{ broken");
    expect(r.session.agent.transport).toBe("auto");
  });

  it("fails a tool-list write before writing, whatever the project file holds", async () => {
    const { r } = bothBroken();
    await r.messages.write("s", "defaultTools", {
      kind: "tool-list",
      edit: { op: "add", entry: "+x" },
    });
    const outcome = failedOutcome(find(r, "settings_write_result")[0]!.outcome);
    expect(outcome.reason).toBe("write-failed");
    expectMessageFromGlobalErrorsOnly(outcome);
    expect(fs.readFileSync(settingsFile(), "utf-8")).toBe("{ broken");
  });

  it("fails a model thinking level write and leaves the session level alone", async () => {
    const { r } = bothBroken();
    await r.messages.writeModelThinking("s", "set", "anthropic", "thinker", "high");
    const outcome = failedOutcome(find(r, "model_thinking_result")[0]!.outcome);
    expect(outcome.reason).toBe("write-failed");
    expectMessageFromGlobalErrorsOnly(outcome);
    expect(fs.readFileSync(settingsFile(), "utf-8")).toBe("{ broken");
    expect(r.session.setThinkingLevel).not.toHaveBeenCalled();
  });
});
