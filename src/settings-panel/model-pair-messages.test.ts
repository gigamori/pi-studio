import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { PostTarget } from "../chat-host.ts";
import type { ViewBoundMsg } from "../webview/protocol.ts";
import { SettingsPanelController, type SettingsPanelHost } from "./controller.ts";
import type { ModelThinkingModelSource } from "./model-thinking.ts";
import {
  parseSettingsWriteRequest,
  SettingsPanelMessages,
  type SettingsPanelMessagesHost,
} from "./panel-messages.ts";
import { CURRENT_SETTINGS_STAGE, SETTINGS_ROWS } from "./rows.ts";
import { buildVscodeRows } from "./vscode-rows.ts";

const vscodeRows = buildVscodeRows(
  JSON.parse(
    fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"),
      "utf-8",
    ),
  ),
);

describe("the model-pair request of a settings write", () => {
  it("accepts a set with a provider and a model id", () => {
    expect(
      parseSettingsWriteRequest({
        kind: "model-pair",
        verb: "set",
        provider: "anthropic",
        modelId: "thinker",
      }),
    ).toEqual({ kind: "model-pair", verb: "set", provider: "anthropic", modelId: "thinker" });
  });

  it("carries the thinking level of a set when there is one", () => {
    expect(
      parseSettingsWriteRequest({
        kind: "model-pair",
        verb: "set",
        provider: "anthropic",
        modelId: "thinker",
        thinking: "high",
      }),
    ).toEqual({
      kind: "model-pair",
      verb: "set",
      provider: "anthropic",
      modelId: "thinker",
      thinking: "high",
    });
  });

  it("accepts a clear and keeps nothing else of it", () => {
    expect(
      parseSettingsWriteRequest({ kind: "model-pair", verb: "clear", provider: "x", extra: 1 }),
    ).toEqual({ kind: "model-pair", verb: "clear" });
  });

  it.each([
    ["a missing verb", { kind: "model-pair", provider: "a", modelId: "b" }],
    ["an unknown verb", { kind: "model-pair", verb: "reset" }],
    ["a set without a provider", { kind: "model-pair", verb: "set", modelId: "b" }],
    ["a set without a model id", { kind: "model-pair", verb: "set", provider: "a" }],
    [
      "a provider that is no string",
      { kind: "model-pair", verb: "set", provider: 1, modelId: "b" },
    ],
    [
      "a model id that is no string",
      { kind: "model-pair", verb: "set", provider: "a", modelId: [] },
    ],
    [
      "a thinking level that is no string",
      { kind: "model-pair", verb: "set", provider: "a", modelId: "b", thinking: 1 },
    ],
  ])("rejects %s", (_name, raw) => {
    expect(parseSettingsWriteRequest(raw)).toBeUndefined();
  });

  it("still takes the four request kinds it took before", () => {
    expect(parseSettingsWriteRequest({ kind: "value", value: 1 })).toEqual({
      kind: "value",
      value: 1,
    });
    expect(parseSettingsWriteRequest({ kind: "reset" })).toEqual({ kind: "reset" });
    expect(parseSettingsWriteRequest({ kind: "toggle", enabled: true })).toEqual({
      kind: "toggle",
      enabled: true,
    });
    expect(parseSettingsWriteRequest({ kind: "tool-list", edit: { op: "reset" } })).toEqual({
      kind: "tool-list",
      edit: { op: "reset" },
    });
  });

  it("does not take a model-map request on a settings write", () => {
    expect(
      parseSettingsWriteRequest({ kind: "model-map", verb: "clear", provider: "a", modelId: "b" }),
    ).toBeUndefined();
  });
});

describe("a model pair written through the message layer", () => {
  let root: string;
  let agentDir: string;
  let cwd: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "settings-model-pair-msg-"));
    agentDir = path.join(root, "agent");
    cwd = path.join(root, "work");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });
    fs.writeFileSync(path.join(agentDir, "settings.json"), "{}", "utf-8");
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function rig() {
    const thinker = {
      provider: "anthropic",
      id: "thinker",
      name: "thinker",
      reasoning: true,
      contextWindow: 1,
    } as unknown as Model<Api>;
    const sm = SettingsManager.create(cwd, agentDir);
    const store: Record<string, unknown> = {};
    const posts: ViewBoundMsg[] = [];
    const panelHost: SettingsPanelHost = {
      writeTarget: () => sm,
      liveSessions: () => [],
      agentDir: () => agentDir,
      vscodeSetting: (key) => store[key],
      vscodeUpdate: async (key, value) => {
        store[key] = value;
      },
      findSettingsModel: (provider, id) =>
        provider === thinker.provider && id === thinker.id ? thinker : undefined,
    };
    const controller = new SettingsPanelController(
      panelHost,
      SETTINGS_ROWS,
      CURRENT_SETTINGS_STAGE,
      vscodeRows,
    );
    const source: ModelThinkingModelSource = {
      listModels: async () => [thinker],
      findModel: (provider, id) => panelHost.findSettingsModel?.(provider, id),
    };
    const messagesHost: SettingsPanelMessagesHost = {
      postEvent: (_target: PostTarget, event) => {
        posts.push(event);
      },
      ensureSession: async () => {},
      originPort: () => ({
        session: undefined,
        saveSettingsForSession: vi.fn(),
        pushState: vi.fn(),
      }),
      surfaceKind: (origin) => (origin === "page" ? "page" : "vscode"),
      openVscodeSetting: vi.fn(),
    };
    return { messages: new SettingsPanelMessages(controller, source, messagesHost), posts, store };
  }

  it("answers with the outcome of the pair, then sends a state that shows the pair set", async () => {
    const { messages, posts, store } = rig();
    await messages.write("face", "modelPair:shellReview", {
      kind: "model-pair",
      verb: "set",
      provider: "anthropic",
      modelId: "thinker",
    });
    expect(posts.map((event) => event.kind)).toEqual(["settings_write_result", "settings_state"]);
    expect(posts[0]).toMatchObject({
      kind: "settings_write_result",
      key: "modelPair:shellReview",
      outcome: { ok: true, key: "modelPair:shellReview" },
    });
    expect(store).toEqual({
      "pi.workspaceSandbox.shellReviewProvider": "anthropic",
      "pi.workspaceSandbox.shellReviewModel": "thinker",
    });
    const state = posts[1] as Extract<ViewBoundMsg, { kind: "settings_state" }>;
    const view = state.snapshot!.modelPairs.find((pair) => pair.id === "shellReview")!;
    expect(view).toMatchObject({ provider: "anthropic", model: "thinker", usable: true });
  });

  it("refuses a page that writes one key of a pair, and says so in the result", async () => {
    const { messages, posts, store } = rig();
    await messages.write("page", "pi.workspaceSandbox.shellReviewModel", {
      kind: "value",
      value: "thinker",
    });
    expect(posts[0]).toMatchObject({
      kind: "settings_write_result",
      outcome: { ok: false, reason: "invalid" },
    });
    expect(store).toEqual({});
  });

  it("refuses a model-pair request for a pair id the table does not have", async () => {
    const { messages, posts } = rig();
    await messages.write("face", "modelPair:nope", { kind: "model-pair", verb: "clear" });
    expect(posts[0]).toMatchObject({
      kind: "settings_write_result",
      outcome: { ok: false, reason: "unknown-key" },
    });
  });
});
