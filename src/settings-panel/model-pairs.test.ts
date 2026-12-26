import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { getChildSessionModelKeysAbsolute } from "../child-session-levels.ts";
import {
  MODEL_PAIRS,
  MODEL_PAIR_KEY_PREFIX,
  findModelPairByKey,
  modelPairOfSettingKey,
  unknownModelPairKeys,
  type ModelPairDef,
} from "./model-pairs.ts";
import { SETTINGS_ROWS } from "./rows.ts";
import { buildVscodeRows, vscodeReflectOf } from "./vscode-rows.ts";

vi.mock("vscode", () => ({}));
vi.mock("@gigamori/pi-subagent", () => ({
  createSubagentTool: () => ({}),
  discoverAgents: async () => [],
}));
vi.mock("@gigamori/pi-todolist", () => ({
  buildTodolistProgress: () => ({}),
  getTodolistState: () => undefined,
  restoreActiveTodolist: () => {},
  setTodolistStateChangeCallback: () => {},
  cleanupTodolistSession: () => {},
}));

const { EXTENSION_TOGGLE_KEYS } = await import("../extensions/index.ts");

const manifest = JSON.parse(
  fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"),
    "utf-8",
  ),
);
const vscodeKeys = new Set(buildVscodeRows(manifest).map((row) => row.key));
const settingsKeys = new Set(SETTINGS_ROWS.map((row) => row.key));

function keysOf(pair: ModelPairDef): string[] {
  return [pair.providerKey, pair.modelKey, ...(pair.thinkingKey ? [pair.thinkingKey] : [])];
}

describe("the table of model pairs", () => {
  it("lists the six pairs in the order default, shell review, router, basic, pro, ultra", () => {
    expect(MODEL_PAIRS.map((pair) => pair.id)).toEqual([
      "default",
      "shellReview",
      "taskflowRouter",
      "childSession.basic",
      "childSession.pro",
      "childSession.ultra",
    ]);
  });

  it("names the keys of each pair", () => {
    expect(
      MODEL_PAIRS.map((pair) => [pair.id, pair.store, pair.providerKey, pair.modelKey]),
    ).toEqual([
      ["default", "settings-json", "defaultProvider", "defaultModel"],
      [
        "shellReview",
        "vscode",
        "pi.workspaceSandbox.shellReviewProvider",
        "pi.workspaceSandbox.shellReviewModel",
      ],
      ["taskflowRouter", "vscode", "pi.taskflow.routerProvider", "pi.taskflow.routerModel"],
      [
        "childSession.basic",
        "vscode",
        "pi.childSession.model.basicProvider",
        "pi.childSession.model.basicModel",
      ],
      [
        "childSession.pro",
        "vscode",
        "pi.childSession.model.proProvider",
        "pi.childSession.model.proModel",
      ],
      [
        "childSession.ultra",
        "vscode",
        "pi.childSession.model.ultraProvider",
        "pi.childSession.model.ultraModel",
      ],
    ]);
  });

  it("takes the keys of a child session pair from the level key helper", () => {
    for (const level of ["basic", "pro", "ultra"] as const) {
      const pair = MODEL_PAIRS.find((candidate) => candidate.id === `childSession.${level}`)!;
      expect([pair.providerKey, pair.modelKey, pair.thinkingKey]).toEqual(
        getChildSessionModelKeysAbsolute(level),
      );
    }
  });

  it("gives a thinking key to the child session pairs only", () => {
    expect(
      MODEL_PAIRS.filter((pair) => pair.thinkingKey !== undefined).map((pair) => pair.id),
    ).toEqual(["childSession.basic", "childSession.pro", "childSession.ultra"]);
  });

  it("keeps each key in one pair and each id once", () => {
    const keys = MODEL_PAIRS.flatMap(keysOf);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toHaveLength(15);
    expect(new Set(MODEL_PAIRS.map((pair) => pair.id)).size).toBe(MODEL_PAIRS.length);
  });

  it("keeps a settings.json pair in settings.json rows and a VS Code pair in the manifest", () => {
    for (const pair of MODEL_PAIRS) {
      const where = pair.store === "settings-json" ? settingsKeys : vscodeKeys;
      for (const key of keysOf(pair)) expect(where.has(key), `${pair.id}: ${key}`).toBe(true);
    }
  });

  it("finds no key of the table missing from the manifest and the settings.json rows", () => {
    expect(unknownModelPairKeys(MODEL_PAIRS, vscodeKeys, settingsKeys)).toEqual([]);
  });

  it("reports a key that is in neither, so a mistyped table fails the check above", () => {
    const mistyped: ModelPairDef[] = [
      ...MODEL_PAIRS,
      { ...MODEL_PAIRS[1]!, id: "mistyped", providerKey: "pi.workspaceSandbox.shellReviewProvidr" },
    ];
    expect(unknownModelPairKeys(mistyped, vscodeKeys, settingsKeys)).toEqual([
      "pi.workspaceSandbox.shellReviewProvidr",
    ]);
  });

  it("puts every key of a VS Code pair in the same reflect class", () => {
    const rebuilds = new Set(EXTENSION_TOGGLE_KEYS.map((key) => `pi.${key}`));
    const classes = MODEL_PAIRS.filter((pair) => pair.store === "vscode").map((pair) => [
      pair.id,
      [...new Set(keysOf(pair).map((key) => vscodeReflectOf(key, false, rebuilds.has(key))))],
    ]);
    expect(classes).toEqual([
      ["shellReview", ["next-use"]],
      ["taskflowRouter", ["next-use"]],
      ["childSession.basic", ["services-rebuild"]],
      ["childSession.pro", ["services-rebuild"]],
      ["childSession.ultra", ["services-rebuild"]],
    ]);
  });

  it("says in words what an empty pair means and what a half-filled one does", () => {
    for (const pair of MODEL_PAIRS) {
      expect(pair.emptyMeaning.length, pair.id).toBeGreaterThan(10);
      expect(pair.partialEffect.length, pair.id).toBeGreaterThan(10);
    }
  });
});

describe("the key of a pair row", () => {
  it("is the id behind the prefix", () => {
    expect(MODEL_PAIR_KEY_PREFIX).toBe("modelPair:");
    expect(findModelPairByKey("modelPair:shellReview")?.id).toBe("shellReview");
    expect(findModelPairByKey("modelPair:childSession.ultra")?.id).toBe("childSession.ultra");
  });

  it("finds nothing for an id that is not in the table or a key without the prefix", () => {
    expect(findModelPairByKey("modelPair:nope")).toBeUndefined();
    expect(findModelPairByKey("shellReview")).toBeUndefined();
    expect(findModelPairByKey("defaultModel")).toBeUndefined();
  });
});

describe("the pair a setting key belongs to", () => {
  it.each(MODEL_PAIRS.flatMap((pair) => keysOf(pair).map((key) => [key, pair.id] as const)))(
    "finds the pair of %s",
    (key, id) => {
      expect(modelPairOfSettingKey(key)?.id).toBe(id);
    },
  );

  it.each([
    "defaultThinkingLevel",
    "pi.workspaceSandbox.shellReview",
    "pi.childSession.stopGraceSeconds",
    "pi.subagent.explicitModels",
  ])("finds no pair for %s", (key) => {
    expect(modelPairOfSettingKey(key)).toBeUndefined();
  });
});
